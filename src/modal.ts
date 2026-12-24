import {
  App,
  Component,
  Editor,
  MarkdownRenderer,
  Modal,
  Notice,
  Platform,
  TFile,
  TFolder,
} from "obsidian";
import { BibleData, LoadResult } from "./bible-data";
import {
  RefSegment,
  formatPlainVerses,
  formatSegments,
  formatVerses,
  groupForInsert,
} from "./formatter";
import type BibleVersePlugin from "./main";
import { extractHeadingSection, stripAnnotations } from "./note-parser";
import {
  formatReference,
  formatReferenceList,
  parseBookOnly,
  parseLinkTarget,
  parseReferenceList,
} from "./reference-parser";
import {
  AtlasMode,
  AtlasSermon,
  CHAPTER_COUNT,
  bookMentionPattern,
  buildSermons,
  compareAtlasSermons,
  passageLabel,
  sermonsForBook,
} from "./atlas";
import { BOOK_BY_ABBREV, BookInfo } from "./books";
import { insertBlock } from "./insert";
import { renderFontControl } from "./font-scale-ui";
import { SearchHit, indexCoverage, searchVerses } from "./search";
import { BibleReference, IndexEntry, Version, VerseData } from "./types";
import { shortLabel, versionNames } from "./versions";
import { BUILD_CANCELLED } from "./verse-index";
import { ConfirmBuildModal } from "./confirm-build-modal";
import {
  MODAL_EXPANDED_WIDTH,
  ModalSize,
  ResizeEdge,
  dragModalSize,
  sanitizeModalSize,
} from "./modal-size";
import { normalizeFolderPath } from "./paths";
import { ResearchItem, chipLabels, groupChildren } from "./research";
import { markCitations, nearestHeadingFor, renderCiteNav, stripFrontmatter } from "./cite-highlight";
import {
  NO_FILTER,
  ResultFilter,
  applyFilter,
  collapseChips,
  facetCounts,
  isFiltered,
  selectBook,
  selectChapter,
  selectTestament,
} from "./result-filter";
import {
  SermonMeta,
  compareSermons,
  dateFromProperty,
  formatSermonDate,
  groupLabel,
  isYearFolder,
  labelColor,
  parseSermonName,
  sermonGroup,
} from "./sermon-meta";

const DEBOUNCE_MS = 150;
/** 인용한 설교·연구 자료: 이보다 많을 때만 앞부분만 보이고 나머지는 [더보기]로 펼친다 */
const CITING_INITIAL = 10;
/** 파일명에 날짜가 없을 때 날짜로 읽을 노트 속성 — 설교는 설교일, 연구 노트는 만든 날 */
const SERMON_DATE_KEYS = ["date", "설교일"] as const;
const RESEARCH_DATE_KEYS = ["date", "created"] as const;
/** 부서 배지 색 수 (styles.css의 .is-c0~7) */
const GROUP_COLORS = 8;
/** 키워드 결과 필터: 권·장 칩이 이보다 많을 때만 결과가 많은 칩만 남기고 나머지는 [더보기]로 펼친다 */
const BOOK_CHIPS_INITIAL = 20;
const CHAPTER_CHIPS_INITIAL = 24;

/** 세션 내 마지막 사용 역본 (Obsidian 재시작 시 설정 기본값으로 리셋) */
let sessionVersion: Version | null = null;

interface PreviewOpts {
  file: TFile;
  title: string;
  /** 있으면 해당 헤딩 섹션만 렌더 (주석 pericope) */
  heading?: string;
  /** 있으면 [검색] 버튼 노출 — 클릭 시 그 참조로 검색 전환 */
  searchInput?: string;
  /** 있으면 렌더 후 이 볼트 경로들을 가리키는 링크를 강조하고 첫 인용 위치로 스크롤 (인용한 설교) */
  highlightPaths?: string[];
  /**
   * 있으면 그 책(약자)을 인용한 곳을 모두 강조한다 — 그 책 절 노트로 가는 링크 + 글자로 적은 표기
   * (「마태복음 5:3」 · 「(마 5:3-12)」). 책 이름으로 찾은 설교 목록에서 연 미리보기 (설교 성경 지도와 같은 강조)
   */
  bookCite?: string;
  /**
   * 이 미리보기를 연 목록 줄(인용한 설교·연구 자료)의 노트 경로 — 미리보기 안의 링크를 따라가도 그대로
   * 물려받아, 왼쪽 줄 표시와 「이전·다음 노트」(⌥↑↓)의 기준이 된다
   */
  rowPath?: string;
}

/** 창을 닫을 때 보던 미리보기 — 다시 열면 빈 화면의 「이어 보기」로 돌아간다 (plugin.resumePoint) */
export interface ResumePoint {
  query: string;
  /** 칩에 보일 이름 — 「요한복음 3:16 › 설교 제목」 */
  label: string;
  opts: PreviewOpts;
}

/**
 * 책 이름만 친 검색(「마태복음」)의 결과 — 그 책으로 한 설교. 설교 성경 지도와 같은 계산을 쓴다
 * (state: 설교 폴더 미지정 "unset" · 폴더 없음 "missing"이면 목록 대신 안내)
 */
interface BookView {
  book: BookInfo;
  state: "unset" | "missing" | "ok";
  /** 그 책이 주 본문인 설교 — 최신순 */
  main: AtlasSermon[];
  /** 본문 안에서 인용만 한 설교까지 — 최신순 */
  all: AtlasSermon[];
  /** 부서 배지 색 (설교 폴더 아래 분류 폴더 순) */
  colors: Map<string, number>;
}

/** 절 목록을 끌어서 고르는 중 — on: 처음 누른 줄이 바뀐 상태(지나가는 줄을 모두 이 상태로), last: 마지막으로 지난 줄 */
interface DragSelect {
  on: boolean;
  last: number;
}

/** 인용한 설교·연구 자료 목록에서 미리보기로 열리는 줄(과 묶음 칩) */
const NOTE_ROW_SELECTOR = ".bible-verse-citing-item, .bible-verse-research-chip";
/** 「이전·다음 노트」 단축키 표기 — 맥은 ⌥, 그 밖은 Alt */
const STEP_KEYS = Platform.isMacOS ? "⌥↑ ⌥↓" : "Alt+↑ Alt+↓";

/** 모달 내 뒤로가기 히스토리의 한 화면 — 미리보기 또는 검색 목록 (단어 검색이면 보던 필터도) */
type NavState =
  | { kind: "preview"; opts: PreviewOpts }
  | { kind: "search"; query: string; filter?: ResultFilter };

/** 약자 → 정식 책 이름 (모르는 약자는 그대로) */
function formatBookName(abbrev: string): string {
  return BOOK_BY_ABBREV.get(abbrev)?.name ?? abbrev;
}

export class VerseInsertModal extends Modal {
  private plugin: BibleVersePlugin;
  private data: BibleData;
  /** null이면 복사 전용 모드 (편집기 없이 팔레트에서 실행) */
  private editor: Editor | null;

  private inputEl!: HTMLInputElement;
  private backBtnEl!: HTMLButtonElement;
  private footerBackBtnEl!: HTMLButtonElement;
  private statusEl!: HTMLElement;
  private versionBarEl!: HTMLElement;
  private listEl!: HTMLElement;
  private contextEl!: HTMLElement;
  private previewEl!: HTMLElement;
  private insertBtnEl!: HTMLButtonElement;
  private citing: string[] = [];
  /** 인용한 설교 [더보기] 펼침 — 새 검색·절 이동으로 다시 그려도 모달이 열려 있는 동안 유지 */
  private citingExpanded = false;
  /** 연구 자료 폴더에서 검색 구절을 링크한 노트 — 위 노트(견해 지도)마다 묶인 하위 노트(원문 발췌) */
  private research: ResearchItem[] = [];
  /** 연구 자료 [더보기] 펼침 — 모달이 열려 있는 동안 유지 */
  private researchExpanded = false;
  /** 펼친 묶음(「원문 발췌 20 ▸」) — `위 노트 경로\n묶음 이름`, 모달이 열려 있는 동안 유지 */
  private researchOpen = new Set<string>();
  /** 미리보기 렌더링 생명주기 관리 (모달 닫힐 때 unload) */
  private previewComponent = new Component();
  /** 지금 미리보기의 렌더 자식 — 다른 미리보기로 바뀌면 떼어 낸다(연쇄 미리보기에서 쌓이지 않게) */
  private previewChild: Component | null = null;
  /** ⌥↑↓로 옆 노트로 넘기는 중 — 뒤로가기 기록을 쌓지 않고 지금 미리보기를 바꿔 끼운다 */
  private stepping = false;
  /** 절 목록 끌어서 고르기 · ⇧+클릭 범위의 기준 줄(마지막으로 누른 줄, 목록을 다시 그리면 -1) */
  private dragSelect: DragSelect | null = null;
  private selectAnchor = -1;
  /** 책 이름만 친 검색의 결과 — null이 아니면 목록 자리에 그 책으로 한 설교가 나온다 (참조 · 단어 검색과 상호 배타) */
  private bookView: BookView | null = null;
  /** 책 설교 목록의 기준 — 주 본문 / 인용 포함. 창이 열려 있는 동안 유지 */
  private bookMode: AtlasMode = "main";
  /** 지금 목록(참조·단어 검색 결과)을 만든 검색어 — 「최근」에 남길 때 쓴다(입력창은 그새 바뀌었을 수 있다) */
  private resultQuery = "";
  private previewOpen = false;
  /** 현재 열려 있는 미리보기 (뒤로가기 히스토리 push용) */
  private currentPreview: PreviewOpts | null = null;
  /** 인용한 설교 미리보기에서 현재 가리키는 인용 블록 — [열기]가 인접 헤딩으로 열 때 사용 */
  private citeCurrent: HTMLElement | null = null;
  /** 모달 내 뒤로가기 스택 — 마우스 뒤로가기·Esc가 이전 화면으로 복귀 */
  private navStack: NavState[] = [];

  private version: Version;
  /** Cmd+클릭으로 고른 병렬 역본 (null이면 단일 역본 삽입) */
  private secondary: Version | null = null;
  private ref: BibleReference | null = null;
  private loaded: LoadResult | null = null;
  /**
   * 참조 검색의 조각 — 참조 하나에 조각 하나(「요3:16; 롬8:28」이면 둘). loaded.verses는 이 조각들의 절을
   * 이어 놓은 것이고, 삽입·복사는 조각마다 블록을 만든다. ref는 첫 조각의 참조
   */
  private segments: Array<{ ref: BibleReference; verses: VerseData[] }> = [];
  /** 절(linkTarget) → 그 절이 속한 조각의 참조 — 여러 참조일 때 줄 머리의 책 이름 */
  private verseRef = new Map<string, BibleReference>();
  /** 여러 참조를 치는 중인 마지막 조각(「요3:16, 롬」의 「롬」) — 상태줄 안내용 */
  private pendingPart: string | undefined;
  /** 키워드 본문 검색 결과 — null이 아니면 키워드 모드 (참조 모드와 상호 배타) */
  private keywordHits: SearchHit[] | null = null;
  private keywordExactTotal = 0;
  /** 키워드 목록의 행/체크박스 참조 — 수백 행 재렌더링 없이 증분 갱신용 */
  private keywordRows: HTMLElement[] = [];
  private keywordChecks = new Map<string, HTMLInputElement>();
  /** 키워드 결과 필터 막대 (범위·권·장) — 목록 바로 위 */
  private filterEl!: HTMLElement;
  private filter: ResultFilter = NO_FILTER;
  /** 필터를 거친 키워드 결과 — 목록·하이라이트·Space·Cmd+A·Cmd+Enter가 보는 범위. 선택·삽입은 keywordHits 전체 */
  private keywordView: SearchHit[] = [];
  /** 자르기 전 유사 결과 수 — 구분선의 "관련성 상위 N절" 표기 판단 */
  private keywordPartialTotal = 0;
  /** (선택 N) 칩 — 필터는 그대로 둔 채 고른 절만 모아 본다 */
  private selectedOnly = false;
  /** 다음 단어 검색에 이어 쓸 필터 — 역본 전환(같은 검색어 재검색)·뒤로가기 복귀 때만 채운다 */
  private restoreFilter: { query: string; filter: ResultFilter } | null = null;
  /** [더보기]로 펼친 칩 줄(권·장) — 모달이 열려 있는 동안 유지 */
  private expandedChips = new Set<"권" | "장">();
  /** 청크 렌더링 세대 — 새 렌더 시작 시 이전 예약 청크 폐기 */
  private renderToken = 0;
  private selected = new Set<string>(); // linkTarget 기준 (장 경계 범위에서 절 번호 중복 방지)
  private highlight = -1; // -1 = 입력창 존, 0+ = 목록 행 인덱스
  private debounceTimer: number | null = null;
  private requestId = 0;
  /** 지금 돌고 있는 검색 — Enter·복사가 이것이 끝나기를 잠깐 기다린다(방금 친 것이 아니라 이전 결과가 들어가지 않게) */
  private searching: Promise<void> | null = null;
  private closed = false;
  /**
   * 「장 전체」로 넓혀 볼 때 다음 검색 결과에 입힐 것 — 원래 찾은 절만 고른 채로 두고 그 절이 보이게 한다
   * (query: 이 검색어의 결과에만 쓴다)
   */
  private afterLoad: { query: string; selected: Set<string>; scrollTo: string } | null = null;
  /** 책 설교 목록의 부서 좁히기 — 창이 열려 있는 동안 유지 (그 책에 없는 부서면 무시) */
  private bookDept: string | null = null;

  constructor(app: App, plugin: BibleVersePlugin, editor: Editor | null) {
    super(app);
    this.plugin = plugin;
    this.data = plugin.bibleData;
    this.editor = editor;
    // 설정에서 뺀 역본이 세션 값으로 남아 있을 수 있다 — 목록 안의 값으로 되돌린다
    this.version = this.resolveVersion(sessionVersion ?? plugin.settings.defaultVersion);
  }

  onOpen() {
    this.modalEl.addClass("bible-verse-modal");
    const { contentEl } = this;
    contentEl.empty();
    this.setupResize();

    // 검색 입력 (+ 뒤로가기 버튼)
    const inputWrap = contentEl.createDiv({ cls: "bible-verse-input-wrap" });
    this.backBtnEl = inputWrap.createEl("button", {
      cls: "bible-verse-back-btn",
      text: "←",
    });
    this.backBtnEl.title = "이전 화면으로 (⌘[ · 마우스 뒤로가기)";
    this.backBtnEl.tabIndex = -1;
    this.backBtnEl.addEventListener("click", () => this.goBack());
    this.inputEl = inputWrap.createEl("input", {
      type: "text",
      placeholder: "예: 요3:16 / 요3:16; 롬8:28 / 시23편 / 낱말(사랑 은혜) / 책 이름(마태복음)",
      cls: "bible-verse-input",
    });
    this.inputEl.addEventListener("input", () => this.scheduleSearch());
    this.updateBackButton();

    // 상태줄 + 역본 세그먼트
    const statusRow = contentEl.createDiv({ cls: "bible-verse-status-row" });
    this.statusEl = statusRow.createDiv({ cls: "bible-verse-status" });
    this.versionBarEl = statusRow.createDiv({ cls: "bible-verse-versions" });
    this.renderVersionBar();

    // 본문 영역: 좌측(목록+컨텍스트) / 우측(미리보기 패널)
    const bodyEl = contentEl.createDiv({ cls: "bible-verse-body" });
    const mainEl = bodyEl.createDiv({ cls: "bible-verse-main" });

    // 단어 검색 결과 필터 (범위·권·장) — 미리보기가 열려도 목록과 같은 폭
    this.filterEl = mainEl.createDiv({ cls: "bible-verse-filter" });

    // 구절 목록
    this.listEl = mainEl.createDiv({ cls: "bible-verse-list" });
    this.listEl.tabIndex = -1;
    this.listEl.addEventListener("keydown", (e) => this.onListKeydown(e));
    // 줄 고르기는 mousedown에서 — 끌어서 여러 줄을 한 번에 고르기 위해(체크박스의 click은 줄마다 막아 둔다)
    this.listEl.addEventListener("mousedown", (e) => this.onListMouseDown(e));
    this.listEl.addEventListener("mouseover", (e) => this.onListMouseOver(e));

    // 컨텍스트: 관련구절 칩 + 주석 + 연구 자료 + 인용한 설교
    this.contextEl = mainEl.createDiv({ cls: "bible-verse-context" });

    // 미리보기 패널 (칩 클릭 시 열림)
    this.previewEl = bodyEl.createDiv({ cls: "bible-verse-preview" });
    this.previewComponent.load();

    // 푸터
    const footer = contentEl.createDiv({ cls: "bible-verse-footer" });
    footer.createDiv({
      cls: "bible-verse-hints",
      text: "Enter 삽입 · ↓ 목록 · Space 선택 · ⇧클릭·끌기 여러 절 · Cmd+Enter 한 절(유지) · Tab 역본 · Cmd+Shift+C 복사 · 뒤로가기(⌘[) 이전 화면",
    });
    const btnGroup = footer.createDiv({ cls: "bible-verse-btn-group" });
    // 글자 크기 「가− 100% 가+」 — 이 창과 설교 성경 지도 창이 같은 값을 쓴다
    renderFontControl(btnGroup, this.plugin, this.containerEl);
    this.footerBackBtnEl = btnGroup.createEl("button", { text: "← 뒤로" });
    this.footerBackBtnEl.title = "이전 화면으로 (⌘[ · 마우스 뒤로가기)";
    this.footerBackBtnEl.tabIndex = -1;
    this.footerBackBtnEl.addEventListener("click", () => this.goBack());
    const copyBtn = btnGroup.createEl("button", { text: "복사" });
    copyBtn.title = "고른 절을 글자만 복사 (Cmd+Shift+C) — 주보·PPT에 붙여 넣기";
    copyBtn.addEventListener("click", () => void this.copySelected());
    this.insertBtnEl = btnGroup.createEl("button", {
      cls: "mod-cta bible-verse-insert-btn",
      text: "삽입",
    });
    this.insertBtnEl.addEventListener("click", () => this.insertSelected(true));
    this.updateBackButton();

    // 키 바인딩 (Scope)
    // 한글을 조합하는 중의 키는 건너뛴다 — 맥에서는 조합을 끝내는 키가 한 번 더 오므로 두 번 처리된다
    // (↓가 두 줄 내려가거나, Enter로 넣고 닫힌 뒤 편집기에 줄바꿈이 하나 더 들어가던 문제)
    this.scope.register([], "Enter", (e) => {
      if (e.isComposing) return;
      e.preventDefault();
      // 빈 화면의 「최근」 칩에 포커스가 있으면 그 검색을 다시 연다
      const active = this.contentEl.ownerDocument.activeElement;
      if (active instanceof HTMLElement && active.closest(".bible-verse-recent")) {
        active.click();
        return;
      }
      void this.whenSettled(() => {
        if (this.bookView) this.enterBookView();
        else this.insertSelected(true);
      });
    });
    this.scope.register(["Mod"], "Enter", (e) => {
      if (e.isComposing) return;
      e.preventDefault();
      void this.whenSettled(() => this.insertHighlighted());
    });
    this.scope.register([], "Tab", (e) => {
      e.preventDefault();
      if (e.isComposing) return;
      this.cycleVersion(1);
    });
    this.scope.register(["Shift"], "Tab", (e) => {
      e.preventDefault();
      if (e.isComposing) return;
      this.cycleVersion(-1);
    });
    this.scope.register(["Mod", "Shift"], "C", (e) => {
      e.preventDefault();
      void this.whenSettled(() => void this.copySelected());
    });
    this.scope.register([], "ArrowDown", (e) => {
      if (e.isComposing) return;
      e.preventDefault();
      this.moveHighlight(1);
    });
    this.scope.register([], "ArrowUp", (e) => {
      if (e.isComposing) return;
      e.preventDefault();
      this.moveHighlight(-1);
    });
    // 앞 장 · 다음 장으로 (참조 하나를 보고 있을 때)
    this.scope.register(["Mod"], "ArrowDown", (e) => {
      if (e.isComposing || !this.chapterNav()) return;
      e.preventDefault();
      this.stepChapter(1);
    });
    this.scope.register(["Mod"], "ArrowUp", (e) => {
      if (e.isComposing || !this.chapterNav()) return;
      e.preventDefault();
      this.stepChapter(-1);
    });
    // 인용한 설교·연구 자료의 이전·다음 노트를 미리보기로 (미리보기가 닫혀 있으면 첫 노트부터)
    this.scope.register(["Alt"], "ArrowDown", (e) => {
      e.preventDefault();
      this.stepNote(1);
    });
    this.scope.register(["Alt"], "ArrowUp", (e) => {
      e.preventDefault();
      this.stepNote(-1);
    });
    // Esc는 onEscapeKey, 마우스 뒤로가기는 onHistoryBack (아래) — 옵시디언 모달이 직접 부른다
    // 옵시디언 탐색 뒤로가기 단축키를 모달 내 뒤로가기로 흡수
    this.scope.register(["Mod"], "[", (e) => {
      e.preventDefault();
      this.goBack();
    });
    this.scope.register(["Mod", "Alt"], "ArrowLeft", (e) => {
      e.preventDefault();
      this.goBack();
    });

    this.renderEmptyState();
    this.inputEl.focus();

    // 폴더 미설정 조기 안내
    if (!this.plugin.settings.otPath.trim() && !this.plugin.settings.ntPath.trim()) {
      this.setStatus(
        "성경 폴더가 아직 설정되지 않았습니다. 설정 → A4P 성경구절에서 구약·신약 성경 폴더를 선택해주세요.",
        "error",
      );
    }
  }

  onClose() {
    this.closed = true;
    this.renderToken++; // 나눠 그리던 목록의 남은 예약을 버린다
    if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
    this.endDragSelect(false);
    // 닫기 직전에 보던 것을 적어 둔다 — 실수로 닫거나 [열기]로 닫혀도 빈 화면에서 이어 갈 수 있게
    this.rememberCurrent();
    this.plugin.resumePoint = this.resumeFromCurrent();
    this.previewComponent.unload();
    this.contentEl.empty();
  }

  // ── 창 크기 (가장자리를 끌어 조절, 설정에 기억) ─────────────

  private savedSize(): ModalSize {
    return sanitizeModalSize(this.plugin.settings.modalWidth, this.plugin.settings.modalHeight);
  }

  /** 저장한 크기를 창에 입힌다 — 화면보다 크지 않게 맞추는 일은 styles.css(96vw · 90vh)가 한다 */
  private applySize(size: ModalSize) {
    const el = this.modalEl;
    el.toggleClass("is-sized-w", size.width > 0);
    el.toggleClass("is-sized-h", size.height > 0);
    if (size.width > 0) el.style.setProperty("--bv-modal-w", `${size.width}px`);
    else el.style.removeProperty("--bv-modal-w");
    if (size.height > 0) el.style.setProperty("--bv-modal-h", `${size.height}px`);
    else el.style.removeProperty("--bv-modal-h");
  }

  /** 좌우·아래 가장자리와 오른쪽 아래 모서리에 끌개를 단다 (휴대폰·태블릿은 창이 화면에 맞춰지므로 뺀다) */
  private setupResize() {
    if (Platform.isMobile) return;
    this.applySize(this.savedSize());
    const edges: Array<[ResizeEdge, string]> = [
      ["w", "끌어서 폭 조절 · 두 번 누르면 기본 크기"],
      ["e", "끌어서 폭 조절 · 두 번 누르면 기본 크기"],
      ["s", "끌어서 높이 조절 · 두 번 누르면 기본 크기"],
      ["se", "끌어서 창 크기 조절 · 두 번 누르면 기본 크기"],
    ];
    for (const [edge, title] of edges) {
      const grip = this.modalEl.createDiv({ cls: `bible-verse-resize is-${edge}` });
      grip.title = title;
      grip.addEventListener("pointerdown", (e) => this.startResize(e, edge, grip));
      grip.addEventListener("dblclick", () => {
        this.applySize({ width: 0, height: 0 });
        void this.saveSize({ width: 0, height: 0 });
      });
    }
  }

  private startResize(e: PointerEvent, edge: ResizeEdge, grip: HTMLElement) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const win = this.modalEl.win;
    const rect = this.modalEl.getBoundingClientRect();
    const start = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      size: this.savedSize(),
    };
    let size = start.size;
    // 끌개의 어디를 잡았든 창 가장자리를 잡은 것으로 친다 — 잡는 순간 창이 몇 px 튀지 않게
    const offsetX = (edge === "w" ? rect.left : rect.right) - e.clientX;
    const offsetY = rect.bottom - e.clientY;
    grip.setPointerCapture(e.pointerId);
    this.modalEl.addClass("is-resizing");
    const onMove = (ev: PointerEvent) => {
      size = dragModalSize(
        start,
        edge,
        ev.clientX + offsetX,
        ev.clientY + offsetY,
        win.innerWidth,
        win.innerHeight,
      );
      // 미리보기 중에는 창이 이미 넓어져 있다 — 보이는 것보다 좁게 저장되지 않게 한다
      if (this.previewOpen && edge !== "s") {
        const floor = Math.min(MODAL_EXPANDED_WIDTH, Math.round(win.innerWidth * 0.96));
        size = { ...size, width: Math.max(size.width, floor) };
      }
      this.applySize(size);
    };
    const onUp = () => {
      grip.removeEventListener("pointermove", onMove);
      grip.removeEventListener("pointerup", onUp);
      grip.removeEventListener("pointercancel", onUp);
      this.modalEl.removeClass("is-resizing");
      void this.saveSize(size);
    };
    grip.addEventListener("pointermove", onMove);
    grip.addEventListener("pointerup", onUp);
    grip.addEventListener("pointercancel", onUp);
  }

  private async saveSize(size: ModalSize) {
    const s = this.plugin.settings;
    if (s.modalWidth === size.width && s.modalHeight === size.height) return;
    s.modalWidth = size.width;
    s.modalHeight = size.height;
    await this.plugin.persist();
  }

  /**
   * Esc — 미리보기 중이면 뒤로가기(연쇄 미리보기는 한 단계씩), 목록에 있으면 입력창으로, 아니면 닫기.
   * 옵시디언 모달은 생성자에서 Escape를 이 메서드에 먼저 묶어 두므로(scope는 먼저 등록한 처리기가 이긴다)
   * scope.register(Escape)를 더하는 대신 이것을 바꾼다 — 예전 방식은 미리보기 중에도 창 전체를 닫았다.
   */
  onEscapeKey(evt: KeyboardEvent) {
    if (evt.defaultPrevented) return;
    evt.preventDefault();
    if (this.previewOpen) {
      if (this.navStack.length > 0) this.goBack();
      else this.dismissPreview();
    } else if (this.highlight >= 0) {
      this.focusInput();
    } else {
      this.close();
    }
  }

  // ── 뒤로가기 (모달 내 히스토리) ────────────────────────

  /**
   * 마우스 뒤로가기 단추(·휴대폰 뒤로가기) — 옵시디언이 맨 위 모달의 이 메서드를 부른다(기본 동작 = 창 닫기).
   * 돌아갈 화면(미리보기·이전 검색)이 있으면 모달 안에서 한 단계 뒤로, 없으면 닫는다.
   */
  onHistoryBack() {
    if (this.previewOpen || this.navStack.length > 0) this.goBack();
    else this.close();
  }

  /** 현재 화면(미리보기 또는 검색 목록)을 히스토리에 저장 — 화면 전환 직전에 호출 */
  private pushNav() {
    if (this.currentPreview) {
      this.navStack.push({ kind: "preview", opts: this.currentPreview });
    } else {
      this.navStack.push({
        kind: "search",
        query: this.inputEl.value,
        filter: this.keywordHits && isFiltered(this.filter) ? this.filter : undefined,
      });
    }
    if (this.navStack.length > 50) this.navStack.shift();
    this.updateBackButton();
  }

  /** 이전 화면으로 복귀 — 미리보기 연쇄 → 검색 목록 → 이전 검색어 순으로 거슬러 간다 */
  private goBack() {
    const state = this.navStack.pop();
    this.updateBackButton();
    if (!state) {
      // 히스토리가 없으면 미리보기만 닫는다 (모달은 유지)
      if (this.previewOpen) this.closePreview();
      return;
    }
    if (state.kind === "preview") {
      void this.openPreview(state.opts, true);
      return;
    }
    this.closePreview();
    // 지금 목록이 그 검색의 결과 그대로면 다시 찾지 않는다 — 다시 찾으면 고른 절이 처음 상태로 돌아가
    // (참조는 전부 선택 · 단어 검색은 전부 해제) 미리보기만 보고 왔는데 엉뚱한 절이 삽입된다
    if (this.resultQuery && state.query.trim() === this.resultQuery) {
      this.inputEl.value = state.query;
      (this.highlight >= 0 ? this.listEl : this.inputEl).focus();
      return;
    }
    this.inputEl.value = state.query;
    if (state.filter) this.restoreFilter = { query: state.query.trim(), filter: state.filter };
    void this.runSearch();
    this.inputEl.focus();
  }

  /**
   * 미리보기를 ✕로 닫는다 — 이 미리보기(와 그 안에서 따라간 링크)가 쌓은 뒤로가기 기록도 걷는다.
   * 기록을 남기면 닫은 뒤의 「뒤로」가 아무 데도 가지 않고 같은 검색을 다시 돌린다.
   */
  private dismissPreview() {
    while (this.navStack[this.navStack.length - 1]?.kind === "preview") this.navStack.pop();
    const top = this.navStack[this.navStack.length - 1];
    if (top?.kind === "search" && this.resultQuery && top.query.trim() === this.resultQuery) {
      this.navStack.pop();
    }
    this.updateBackButton();
    this.closePreview();
  }

  /** 뒤로 갈 화면이 있을 때만 뒤로가기 버튼들(검색창 옆·푸터) 활성화 */
  private updateBackButton() {
    const disabled = this.navStack.length === 0;
    if (this.backBtnEl) this.backBtnEl.disabled = disabled;
    if (this.footerBackBtnEl) this.footerBackBtnEl.disabled = disabled;
  }

  // ── 검색 ──────────────────────────────────────────────

  private scheduleSearch() {
    if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
    this.debounceTimer = window.setTimeout(() => void this.runSearch(), DEBOUNCE_MS);
  }

  /** 지금 입력으로 검색한다 — 기다리던 예약은 지우고, 돌고 있는 검색을 적어 둔다(whenSettled가 기다린다) */
  private runSearch(): Promise<void> {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    const run = this.doSearch();
    this.searching = run;
    void run.finally(() => {
      if (this.searching === run) this.searching = null;
    });
    return run;
  }

  /**
   * 방금 친 검색이 끝난 뒤에 실행한다 — 「요3:17」을 치고 곧바로 Enter를 눌러도 이전 결과(3:16)가 아니라
   * 3:17이 들어가게. 오래 걸리는 검색(본문 인덱스를 처음 만드는 중)은 기다리지 않고 알린다.
   */
  private async whenSettled(action: () => void) {
    const pending = this.debounceTimer !== null ? this.runSearch() : this.searching;
    if (pending) {
      const done = await Promise.race([
        pending.then(() => true),
        new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), 1500)),
      ]);
      if (this.closed) return;
      if (!done) {
        new Notice("아직 찾는 중입니다 — 결과가 나온 뒤에 다시 눌러 주세요.");
        return;
      }
    }
    action();
  }

  private async doSearch() {
    const query = this.inputEl.value.trim();
    const id = ++this.requestId;
    // 역본 전환·뒤로가기가 남긴 필터는 이번 검색 한 번에만 쓴다
    const restore = this.restoreFilter;
    this.restoreFilter = null;
    if (this.previewOpen) {
      this.pushNav(); // 미리보기 중 새 검색 — 뒤로가기로 미리보기 복귀 가능하게
      this.closePreview();
    }

    if (!query) {
      this.ref = null;
      this.loaded = null;
      this.keywordHits = null;
      this.bookView = null;
      this.renderEmptyState();
      return;
    }

    // 책 이름만 친 입력(「마태복음」 · 「마」) — 그 책으로 한 설교 목록
    this.bookView = null;
    const onlyBook = parseBookOnly(query);
    if (onlyBook) {
      this.runBookSearch(onlyBook, query);
      return;
    }

    const parsed = parseReferenceList(query);
    if (!parsed.ok) {
      // 참조 형태가 아닌 입력(예: "사랑 은혜")은 본문 키워드 검색으로 폴백
      if (parsed.kind === "unrecognized" && query.length >= 2) {
        await this.runKeywordSearch(query, id, restore);
        return;
      }
      this.failReference(parsed.reason);
      return;
    }

    const loadingTimer = window.setTimeout(() => {
      if (id === this.requestId) this.listEl.setText("불러오는 중...");
    }, 150);

    const strip = this.plugin.settings.stripAnnotations;
    const outcomes = await Promise.all(parsed.refs.map((ref) => this.data.loadVerses(ref, strip)));
    window.clearTimeout(loadingTimer);
    if (id !== this.requestId) return; // 더 새로운 검색이 이미 시작됨

    // 참조마다 조각 하나 — 못 읽은 참조는 빼고 까닭을 상태줄에(전부 못 읽었으면 오류), 겹친 절은 처음 것만
    const segments: Array<{ ref: BibleReference; verses: VerseData[] }> = [];
    const notices: string[] = [];
    const seen = new Set<string>();
    let firstError = "";
    outcomes.forEach((outcome, i) => {
      const ref = parsed.refs[i];
      if (!outcome.ok) {
        firstError ||= outcome.reason;
        notices.push(parsed.refs.length > 1 ? `${formatReference(ref)}: ${outcome.reason}` : outcome.reason);
        return;
      }
      if (outcome.result.notice) notices.push(outcome.result.notice);
      const verses = outcome.result.verses.filter((v) => !seen.has(v.linkTarget));
      for (const v of verses) seen.add(v.linkTarget);
      if (verses.length > 0) segments.push({ ref, verses });
    });
    if (segments.length === 0) {
      this.failReference(firstError || "구절을 찾지 못했습니다.");
      return;
    }

    const verses = segments.flatMap((seg) => seg.verses);
    this.segments = segments;
    this.verseRef = new Map(segments.flatMap((seg) => seg.verses.map((v) => [v.linkTarget, seg.ref])));
    this.pendingPart = parsed.pending;
    this.ref = segments[0].ref;
    this.loaded = { verses, notice: notices.join(" · ") || undefined };
    this.keywordHits = null;
    this.resultQuery = query;
    this.selected = new Set(verses.map((v) => v.linkTarget));
    this.highlight = -1;
    // 「장 전체」로 넓혀 본 것 — 원래 찾은 절만 고른 채로, 그 절부터 보이게
    const after = this.afterLoad?.query === query ? this.afterLoad : null;
    this.afterLoad = null;
    if (after) {
      const kept = verses.filter((v) => after.selected.has(v.linkTarget));
      if (kept.length > 0) this.selected = new Set(kept.map((v) => v.linkTarget));
      this.highlight = verses.findIndex((v) => v.linkTarget === after.scrollTo);
    }
    const versePaths = verses.map((v) => v.path ?? "");
    this.citing = this.data.citingNotes(versePaths);
    this.research = this.data.researchNotes(versePaths);

    this.renderReferenceStatus();
    this.renderList();
    this.renderContext();
    if (after && this.highlight >= 0) {
      this.listRow(this.highlight)?.scrollIntoView({ block: "center" });
    }
  }

  // ── 장 넘기기: 앞 장 · 장 전체 · 다음 장 ─────────────────

  /**
   * 지금 참조에서 갈 수 있는 장 — 참조 하나(한 장 안)를 보고 있을 때만. 앞·다음 장은 그 책의 장 수 안에서,
   * whole은 절·범위를 보고 있을 때 「이 장 전체」로 넓혀 볼 수 있다는 뜻
   */
  private chapterNav(): { abbrev: string; chapter: number; prev: number; next: number; whole: boolean } | null {
    if (this.keywordHits || this.bookView || !this.loaded || this.segments.length !== 1) return null;
    const ref = this.segments[0].ref;
    if (ref.chapterEnd !== undefined && ref.chapterEnd !== ref.chapter) return null;
    const max = CHAPTER_COUNT[ref.abbrev] ?? 0;
    return {
      abbrev: ref.abbrev,
      chapter: ref.chapter,
      prev: ref.chapter > 1 ? ref.chapter - 1 : 0,
      next: ref.chapter < max ? ref.chapter + 1 : 0,
      whole: ref.verseStart !== undefined,
    };
  }

  /** 다른 검색어로 옮긴다 — 지금 화면은 뒤로가기 기록에 남긴다 */
  private jumpTo(query: string) {
    if (!this.previewOpen) this.pushNav(); // 미리보기 중이면 runSearch가 남긴다
    this.inputEl.value = query;
    void this.runSearch();
    this.inputEl.focus();
  }

  private stepChapter(dir: 1 | -1) {
    const nav = this.chapterNav();
    const target = nav ? (dir > 0 ? nav.next : nav.prev) : 0;
    if (nav && target) this.jumpTo(`${nav.abbrev}${target}`);
  }

  /** 절·범위를 보다가 그 장 전체로 — 원래 찾은 절만 고른 채, 그 절이 가운데 보이게 (앞뒤 문맥 읽기) */
  private showWholeChapter() {
    const nav = this.chapterNav();
    if (!nav?.whole || !this.loaded) return;
    const query = `${nav.abbrev}${nav.chapter}`;
    this.afterLoad = {
      query,
      selected: new Set(this.selected),
      scrollTo: this.loaded.verses[Math.max(this.highlight, 0)]?.linkTarget ?? "",
    };
    this.jumpTo(query);
  }

  /** 필터 막대 자리에 「장」 줄 — ‹ 앞 장 · 이 장 전체 · 다음 장 › */
  private renderChapterNav() {
    const nav = this.chapterNav();
    if (!nav || (!nav.prev && !nav.next && !nav.whole)) return;
    const unit = nav.abbrev === "시" ? "편" : "장";
    const mod = Platform.isMacOS ? "⌘" : "Ctrl+";
    const chips = this.filterRow(unit);
    const chip = (label: string, title: string, onClick: () => void) => {
      const btn = chips.createEl("button", { cls: "bible-verse-chip bible-verse-chapter-chip", text: label });
      btn.title = title;
      btn.tabIndex = -1;
      btn.addEventListener("click", onClick);
    };
    if (nav.prev) chip(`‹ ${nav.prev}${unit}`, `앞 ${unit} (${mod}↑)`, () => this.stepChapter(-1));
    if (nav.whole) {
      chip(
        `${nav.chapter}${unit} 전체`,
        `앞뒤 문맥 보기 — 지금 찾은 절은 고른 채로 ${nav.chapter}${unit} 전체를 펼칩니다`,
        () => this.showWholeChapter(),
      );
    }
    if (nav.next) chip(`${nav.next}${unit} ›`, `다음 ${unit} (${mod}↓)`, () => this.stepChapter(1));
  }

  /** 참조 검색 실패 — 결과를 비우고 까닭을 상태줄에 */
  private failReference(reason: string) {
    this.ref = null;
    this.loaded = null;
    this.segments = [];
    this.keywordHits = null;
    this.renderVersionBar();
    this.setStatus(reason, "error");
    this.clearResults();
    this.updateInsertButton();
  }

  /** 지금 참조 결과의 이름 — 「요한복음 3:16」 · 여러 참조면 「요한복음 3:16 · 로마서 8:28」 */
  private refLabel(): string {
    return formatReferenceList(this.segments.map((seg) => seg.ref));
  }

  /** 참조 모드 상태줄 — 불러온 절 전부에 현재 역본 본문이 없으면 원인을 안내한다 */
  private renderReferenceStatus() {
    if (!this.ref || !this.loaded) return;
    const { verses, notice } = this.loaded;
    const label = this.refLabel();
    if (verses.length > 0 && !verses.some((v) => v.texts[this.version])) {
      this.setStatus(
        `${label} — 이 구절 노트에 '${this.version}' 콜아웃이 없습니다. Tab으로 다른 역본을 보세요.`,
        "warn",
      );
      return;
    }
    const noticeText = notice ? ` — ${notice}` : "";
    // 여러 참조를 치는 중 — 마지막 조각이 아직 참조가 아니면 앞의 것만 보여 주고 있다고 알린다
    const pendingText = this.pendingPart ? ` · 「${this.pendingPart}」 입력 중` : "";
    this.setStatus(
      `${label} (${verses.length}절)${noticeText}${pendingText}`,
      notice ? "warn" : "ok",
    );
  }

  /**
   * 본문 키워드 검색 — 첫 실행 시 인덱스를 빌드(진행률 표시)한 뒤 선형 스캔.
   * restore: 역본 전환·뒤로가기로 같은 검색어를 다시 찾을 때 이어 쓸 필터 (새 검색어면 무시)
   */
  private async runKeywordSearch(
    query: string,
    id: number,
    restore: { query: string; filter: ResultFilter } | null,
  ) {
    this.ref = null;
    this.loaded = null;
    this.renderVersionBar();

    // 저사양 PC용 토글 — 꺼져 있으면 인덱스 빌드·캐시 로드 없이 안내만
    if (!this.plugin.settings.enableKeywordSearch) {
      this.keywordHits = null;
      this.clearResults();
      this.setStatus(
        "본문 키워드 검색이 꺼져 있습니다 — 장절 참조(예: 요3:16)로 검색하거나 설정 → A4P 성경구절에서 켜주세요.",
        "warn",
      );
      this.updateInsertButton();
      return;
    }

    const index = this.plugin.verseIndex;
    if (index.status !== "ready") {
      this.clearResults();
      this.setStatus("본문 인덱스 준비 중… (처음 한 번만 걸립니다)", "muted");
      const err = await index.ensureBuilt(
        (done, total) => {
          if (id === this.requestId) {
            this.setStatus(
              `본문 인덱스 생성 중… (${done.toLocaleString()}/${total.toLocaleString()})`,
              "muted",
            );
          }
        },
        // 디스크 캐시가 없어 3만 파일 전체 읽기가 필요할 때만 확인창이 뜬다
        (fileCount) => ConfirmBuildModal.ask(this.app, fileCount),
      );
      this.inputEl.focus(); // 확인창이 포커스를 가져갔을 수 있다
      if (id !== this.requestId) return;
      if (err) {
        this.keywordHits = null;
        this.setStatus(err, err === BUILD_CANCELLED ? "warn" : "error");
        this.updateInsertButton();
        return;
      }
    }
    if (id !== this.requestId) return;

    const versions: Version[] =
      this.plugin.settings.keywordSearchScope === "all"
        ? [this.version, ...this.names().filter((v) => v !== this.version)]
        : [this.version];
    const outcome = searchVerses(index.entries, query, { versions });

    this.keywordHits = outcome.hits;
    this.resultQuery = query;
    this.keywordExactTotal = outcome.exactTotal;
    this.keywordPartialTotal = outcome.partialTotal;
    // 새 검색어는 필터 없이 시작 — 역본 전환·뒤로가기로 같은 검색어를 다시 찾을 때만 이어 쓴다
    this.filter = restore && restore.query === query ? restore.filter : NO_FILTER;
    this.selectedOnly = false;
    this.selected = new Set(); // 키워드 결과는 기본 선택 없음 (참조 모드와 반대)
    this.citing = [];
    this.research = [];

    const scopeLabel =
      this.plugin.settings.keywordSearchScope === "all" ? "전체 역본" : this.version;
    // 한쪽 testament만 등록된 볼트 — 0건의 이유(미등록)를 설명해 오해를 막는다
    const coverage = indexCoverage(index.entries);
    const missingTestament = (["구약", "신약"] as const).filter((t) => !coverage[t]);
    const coverageNote =
      missingTestament.length === 1
        ? ` (${missingTestament[0]} 구절 미등록 — 등록된 범위에서만 검색됩니다)`
        : "";
    const hits = outcome.hits;
    // 따옴표 구절 검색은 검색어에 이미 따옴표가 있다 — 한 번 더 감싸지 않는다
    const shown = outcome.phrase ? query : `"${query}"`;
    if (hits.length === 0) {
      this.setStatus(
        outcome.phrase
          ? `${shown} — 이 말이 그대로 든 절이 없습니다 (${scopeLabel}) · 따옴표를 빼면 낱말이 떨어져 있는 절도 찾습니다${coverageNote}`
          : `${shown} — 일치하는 절이 없습니다 (${scopeLabel})${coverageNote}`,
        "warn",
      );
    } else if (hits[0].tier === "fuzzy") {
      this.setStatus(
        `${shown} — 정확히 일치하는 절이 없어 비슷한 절 ${hits.length}개를 표시합니다${coverageNote}`,
        "warn",
      );
    } else {
      const exactShown = hits.filter((h) => h.tier === "exact").length;
      const partialShown = hits.length - exactShown;
      const partialLabel = partialShown > 0 ? ` · 유사 ${partialShown}절` : "";
      // 낱말이 여럿이면 따옴표 구절 검색을 한 번 알려 준다 (유사 결과가 섞였을 때 가장 쓸모 있다)
      const phraseTip =
        !outcome.phrase && partialShown > 0 ? ` · "따옴표"로 묶으면 그 말 그대로만` : "";
      this.setStatus(
        `${shown} ${outcome.phrase ? "그대로 찾기" : "본문 검색"} (${scopeLabel}) — ${exactShown.toLocaleString()}절${partialLabel}${phraseTip}${coverageNote}`,
        "ok",
      );
    }
    this.refreshKeywordView();
  }

  // ── 렌더링 ────────────────────────────────────────────

  private renderEmptyState() {
    this.setStatus(
      this.plugin.settings.enableKeywordSearch
        ? "장절 참조 또는 키워드를 입력하세요 (예: 요3:16, 사랑 은혜)"
        : "장절 참조를 입력하세요 (예: 요3:16, 시23편)",
      "muted",
    );
    this.clearResults();
    this.renderRecents();
    this.renderVersionBar();
    this.updateInsertButton();
  }

  // ── 책 이름으로 찾기: 그 책으로 한 설교 ──────────────────

  /**
   * 책 이름만 친 검색 — 설교 폴더의 설교 가운데 그 책을 다룬 것을 모은다(설교 성경 지도와 같은 계산,
   * 메타데이터 캐시만 읽어 노트를 열지 않는다). 주 본문 설교가 기본이고 「인용 포함」으로 넓힌다.
   */
  private runBookSearch(book: BookInfo, query: string) {
    this.ref = null;
    this.loaded = null;
    this.keywordHits = null;
    this.selected = new Set();
    this.highlight = -1;
    this.citing = [];
    this.research = [];
    this.clearResults();

    const input = this.data.sermonAtlasInput();
    const sermons = input.state === "ok" ? buildSermons(input.notes) : [];
    const pick = (mode: AtlasMode) => sermonsForBook(sermons, book.abbrev, mode).sort(compareAtlasSermons);
    this.bookView = {
      book,
      state: input.state,
      main: pick("main"),
      all: pick("all"),
      colors: this.groupColors(input.root),
    };
    this.resultQuery = query;
    this.renderVersionBar();
    this.updateInsertButton();
    this.renderBookView();
  }

  /** 지금 보일 기준 — 주 본문 설교가 없고 인용한 설교만 있으면 인용 포함으로 보여 준다 */
  private bookModeShown(view: BookView): AtlasMode {
    return this.bookMode === "main" && view.main.length === 0 && view.all.length > 0
      ? "all"
      : this.bookMode;
  }

  private renderBookView() {
    const view = this.bookView;
    if (!view) return;
    const { book } = view;
    this.filterEl.empty();
    this.listEl.empty();
    this.contextEl.empty();
    const example = `${book.abbrev}1:1`;

    if (view.state !== "ok") {
      this.setStatus(`${book.name} — 장·절을 이어서 입력하면 구절을 찾습니다 (예: ${example})`, "muted");
      this.listEl.createDiv({
        cls: "bible-verse-filter-empty",
        text:
          view.state === "unset"
            ? "책 이름만 입력하면 그 책으로 한 설교를 보여 줍니다 — 설정 → A4P 성경구절 → 설교 폴더 경로를 지정해 주세요."
            : "설정의 설교 폴더 경로를 찾을 수 없어 이 책으로 한 설교를 보여 주지 못합니다 — 설정에서 경로를 확인해 주세요.",
      });
      return;
    }

    const mode = this.bookModeShown(view);
    const inMode = mode === "main" ? view.main : view.all;
    // 부서로 좁히기 — 그 기준에 부서가 둘 이상일 때만 (고른 부서가 이 책에 없으면 전체)
    const deptCounts = new Map<string, number>();
    for (const s of inMode) if (s.dept) deptCounts.set(s.dept, (deptCounts.get(s.dept) ?? 0) + 1);
    const dept = this.bookDept && deptCounts.has(this.bookDept) ? this.bookDept : null;
    const list = dept ? inMode.filter((s) => s.dept === dept) : inMode;
    this.setStatus(
      view.all.length === 0
        ? `${book.name} — 이 책으로 한 설교가 없습니다 · 장·절을 이어서 입력하면 구절을 찾습니다 (예: ${example})`
        : `${book.name} 설교 ${list.length}편 (${mode === "main" ? "주 본문" : "인용 포함"}${dept ? ` · ${dept}` : ""}) · ↓ Enter로 넘겨 보기 · 장·절을 이어서 입력하면 구절을 찾습니다`,
      view.all.length === 0 ? "muted" : "ok",
    );
    if (view.all.length === 0) return;

    // 기준 줄 — 주 본문 / 인용 포함 (칩 숫자 = 누르면 나오는 편수)
    const chips = this.filterRow("기준");
    const modeChip = (label: string, value: AtlasMode, count: number, title: string) => {
      const btn = chips.createEl("button", { cls: "bible-verse-chip bible-verse-filter-chip" });
      btn.toggleClass("is-active", mode === value);
      btn.createSpan({ text: label });
      btn.createSpan({ cls: "bible-verse-filter-count", text: count.toLocaleString() });
      btn.title = title;
      btn.tabIndex = -1;
      if (count === 0 && mode !== value) btn.disabled = true;
      btn.addEventListener("click", () => {
        this.bookMode = value;
        if (this.previewOpen) this.dismissPreview();
        this.renderBookView();
        this.inputEl.focus();
      });
    };
    modeChip("주 본문", "main", view.main.length, `설교 본문이 ${book.name}인 설교`);
    modeChip("인용 포함", "all", view.all.length, `설교 안에서 ${book.name} 구절을 인용만 한 설교까지`);
    if (list.length >= 2 && !Platform.isMobile) {
      chips.createSpan({ cls: "bible-verse-citing-hint", text: `↓ ↑ 넘겨 보기 · Enter 열기` }).title =
        "↓ ↑ 로 이전·다음 설교를 미리보기로 넘깁니다 · Enter는 보고 있는 설교를 새 탭으로 · ⌘/Ctrl+클릭도 새 탭";
    }
    if (deptCounts.size >= 2) {
      const deptRow = this.filterRow("부서");
      const deptChip = (label: string, value: string | null, count: number) => {
        const btn = deptRow.createEl("button", { cls: "bible-verse-chip bible-verse-filter-chip" });
        btn.toggleClass("is-active", dept === value);
        btn.createSpan({ text: label });
        btn.createSpan({ cls: "bible-verse-filter-count", text: count.toLocaleString() });
        btn.tabIndex = -1;
        btn.addEventListener("click", () => {
          this.bookDept = dept === value ? null : value;
          if (this.previewOpen) this.dismissPreview();
          this.renderBookView();
          this.inputEl.focus();
        });
      };
      deptChip("전체", null, inMode.length);
      for (const [name, n] of Array.from(deptCounts).sort((a, b) => b[1] - a[1])) deptChip(name, name, n);
    }

    // 설교 줄 — 인용한 설교와 같은 모양(날짜 · 부서 · 제목 · 본문), 찾은 것은 전부 보여 준다(목록이 스크롤)
    const hasGroups = list.some((s) => s.dept);
    this.setListFloor(list.length);
    const section = this.listEl.createDiv({ cls: "bible-verse-citing bible-verse-book-sermons" });
    const rows = section.createDiv({
      cls: `bible-verse-citing-list${hasGroups ? "" : " is-flat"}`,
    });
    for (const s of list) {
      const path = this.bookSermonPath(s, book.abbrev);
      const meta = { ...this.noteMeta(s.paths[0], SERMON_DATE_KEYS) };
      if (!meta.date && s.date) meta.date = s.date;
      // 본문 칸 — 이 책의 본문, 인용만 한 설교는 그 설교의 주 본문 뒤에 (인용)
      const own = s.main.filter((p) => p.book === book.abbrev).map(passageLabel);
      meta.passage = own.length
        ? own.join(", ")
        : s.main.length
          ? `${s.main.map(passageLabel).join(", ")} (인용)`
          : "(인용)";
      const row = this.noteRow(rows, { path, meta, group: s.dept || undefined }, hasGroups ? view.colors : null, (e) =>
        this.onBookSermonClick(e, path, book.abbrev),
      );
      if (s.paths.length > 1) row.title = s.paths.join("\n");
    }
    this.syncCitingActive();
  }

  /** 책 설교 목록에서 Enter — 미리보기가 열려 있으면 그 설교를 새 탭으로, 아니면 첫 설교를 미리보기로 */
  private enterBookView() {
    if (this.previewOpen) {
      this.previewEl.querySelector<HTMLButtonElement>(".bible-verse-preview-actions .mod-cta")?.click();
      return;
    }
    this.stepNote(1);
  }

  /** 같은 설교로 묶인 노트가 여럿이면 본문에 그 책 링크가 있는 판을 먼저 */
  private bookSermonPath(s: AtlasSermon, abbrev: string): string {
    if (s.paths.length < 2) return s.paths[0];
    return s.paths.find((p) => this.data.versePathsLinkedFrom(p, abbrev).length > 0) ?? s.paths[0];
  }

  /** 책 설교 줄 클릭 — 미리보기에서 그 책 인용 위치 강조, ⌘/Ctrl+클릭이면 새 탭으로 바로 */
  private onBookSermonClick(e: MouseEvent, path: string, abbrev: string) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    if (e.metaKey || e.ctrlKey) {
      void this.app.workspace.openLinkText(path, "", true);
      this.close();
      return;
    }
    const replace = this.stepping && this.previewOpen;
    if (replace) {
      while (this.navStack[this.navStack.length - 1]?.kind === "preview") this.navStack.pop();
      this.updateBackButton();
    }
    void this.openPreview({ file, title: file.basename, bookCite: abbrev, rowPath: path }, replace);
  }

  // ── 빈 화면: 이어 보기 · 최근 찾은 구절 ─────────────────

  /**
   * 빈 화면에 「이어 보기」(창을 닫을 때 보던 미리보기)와 「최근」(삽입·복사했거나 결과를 본 채 닫은 검색) 칩.
   * 누르면 다시 치지 않고 그 검색으로 간다. 기록이 없으면 아무것도 그리지 않는다.
   */
  private renderRecents() {
    const recents = this.plugin.recentSearches();
    const resume = this.validResume();
    if (recents.length === 0 && !resume) return;
    const wrap = this.listEl.createDiv({ cls: "bible-verse-recent" });
    // ← → 로 칩 사이를 옮긴다 (↑ ↓ 는 창의 단축키가 moveRecentFocus로 넘긴다)
    wrap.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      e.stopPropagation();
      this.moveRecentFocus(e.key === "ArrowRight" ? 1 : -1);
    });

    if (resume) {
      const row = wrap.createDiv({ cls: "bible-verse-recent-row" });
      row.createSpan({ cls: "bible-verse-context-label", text: "이어 보기" });
      const btn = row.createEl("button", {
        cls: "bible-verse-chip is-note bible-verse-recent-chip",
        text: `↩ ${resume.label}`,
      });
      btn.title = "창을 닫을 때 보던 미리보기로 돌아갑니다";
      btn.addEventListener("click", () => void this.resumePreview(resume));
    }

    if (recents.length === 0) return;
    const row = wrap.createDiv({ cls: "bible-verse-recent-row" });
    row.createSpan({ cls: "bible-verse-context-label", text: "최근" });
    for (const r of recents) {
      const btn = row.createEl("button", {
        cls: `bible-verse-chip bible-verse-recent-chip${r.keyword ? " is-keyword" : ""}`,
        text: r.label,
      });
      btn.title = r.keyword ? `"${r.query}" 본문 검색 다시 하기` : `${r.label} 다시 찾기`;
      btn.addEventListener("click", () => {
        this.inputEl.value = r.query;
        void this.runSearch();
        this.inputEl.focus();
      });
    }
    const clearBtn = row.createEl("button", { cls: "bible-verse-chip is-toggle", text: "기록 지우기" });
    clearBtn.title = "최근 찾은 구절 기록을 지웁니다 (노트는 바뀌지 않습니다)";
    clearBtn.addEventListener("click", () => {
      this.plugin.clearRecentSearches();
      this.renderEmptyState();
      this.inputEl.focus();
    });
  }

  /** 빈 화면에서 ↓ ↑ — 입력창 ↔ 「최근」 칩 사이를 옮긴다 */
  private moveRecentFocus(dir: 1 | -1) {
    const chips = Array.from(this.listEl.querySelectorAll<HTMLElement>(".bible-verse-recent button"));
    if (chips.length === 0) return;
    const idx = chips.indexOf(this.contentEl.ownerDocument.activeElement as HTMLElement);
    const next = idx + dir;
    if (next < 0) {
      this.inputEl.focus();
      return;
    }
    chips[Math.min(next, chips.length - 1)].focus();
  }

  /** 이어 볼 미리보기 — 그새 노트가 없어졌으면 없음 */
  private validResume(): ResumePoint | null {
    const point = this.plugin.resumePoint;
    if (!point) return null;
    return this.app.vault.getAbstractFileByPath(point.opts.file.path) instanceof TFile ? point : null;
  }

  /** 「이어 보기」 — 그때의 검색을 다시 하고, 보던 미리보기를 연다 */
  private async resumePreview(point: ResumePoint) {
    this.inputEl.value = point.query;
    this.inputEl.focus();
    await this.runSearch();
    // 그새 다른 것을 쳤거나 검색이 실패했으면 미리보기는 열지 않는다
    if (this.inputEl.value !== point.query) return;
    if (!this.loaded && !this.keywordHits && !this.bookView) return;
    void this.openPreview(point.opts);
  }

  /** 닫을 때 적어 둘 「이어 보기」 — 미리보기 중이었으면 그것, 검색만 하다 닫았으면 지우고, 빈 화면이면 그대로 */
  private resumeFromCurrent(): ResumePoint | null {
    const opts = this.currentPreview;
    if (!opts) return this.resultQuery ? null : this.plugin.resumePoint;
    if (!this.resultQuery) return null;
    const what = this.bookView
      ? `${this.bookView.book.name} 설교`
      : this.ref && !this.keywordHits
        ? this.refLabel()
        : this.resultQuery;
    return { query: this.resultQuery, label: `${what} › ${opts.title}`, opts };
  }

  /** 지금 결과를 「최근」에 남긴다 — 삽입·복사할 때와 창을 닫을 때 */
  private rememberCurrent() {
    const query = this.resultQuery;
    if (!query) return;
    if (this.bookView) {
      if (this.bookView.all.length > 0) {
        this.plugin.rememberSearch({ query, label: `${this.bookView.book.name} 설교` });
      }
    } else if (this.keywordHits) {
      if (this.keywordHits.length > 0) this.plugin.rememberSearch({ query, label: query, keyword: true });
    } else if (this.ref && this.loaded && this.loaded.verses.length > 0) {
      this.plugin.rememberSearch({ query, label: this.refLabel() });
    }
  }

  /** 결과 영역(필터 막대·목록·컨텍스트)을 비운다 — 오류·빈 입력·인덱스 준비 중 */
  private clearResults() {
    this.renderToken++; // 나눠 그리던 목록의 남은 예약을 버린다(지운 화면 아래에 이전 줄이 붙지 않게)
    this.setListFloor(0);
    this.resultQuery = "";
    this.filterEl.empty();
    this.listEl.empty();
    this.contextEl.empty();
  }

  /**
   * 목록이 지킬 줄 수(최대 5) — 창이 화면에 닿아 줄어들 때 절 목록이 이만큼은 보이게 한다(styles.css).
   * 줄이 적은 목록은 그 줄 수만큼만 차지한다.
   */
  private setListFloor(rows: number) {
    this.listEl.style.setProperty("--bv-rows", String(Math.max(0, Math.min(rows, 5))));
  }

  private setStatus(text: string, kind: "ok" | "warn" | "error" | "muted") {
    this.statusEl.setText(text);
    this.statusEl.className = `bible-verse-status is-${kind}`;
  }

  private renderVersionBar() {
    this.syncVersionState();
    this.versionBarEl.empty();
    // 참조 모드에서 불러온 절 전부에 본문이 없는 역본은 흐리게 — 이 구절에 어떤 역본이 있는지 한눈에
    const loadedVerses = !this.keywordHits && this.loaded ? this.loaded.verses : null;
    for (const def of this.plugin.settings.versions) {
      const v = def.name;
      const empty =
        !!loadedVerses &&
        loadedVerses.length > 0 &&
        !loadedVerses.some((verse) => verse.texts[v]);
      const cls = [
        "bible-verse-version-btn",
        v === this.version ? "is-active" : "",
        v === this.secondary ? "is-secondary" : "",
        empty ? "is-empty" : "",
      ]
        .filter(Boolean)
        .join(" ");
      const btn = this.versionBarEl.createEl("button", { cls, text: shortLabel(def) });
      btn.title = `${v} — 클릭: 역본 선택 · Cmd+클릭: 병렬 역본 지정/해제${
        empty ? " · 이 구절에는 본문 없음" : ""
      }`;
      btn.tabIndex = -1;
      btn.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey) this.toggleSecondary(v);
        else this.setVersion(v);
        // 누른 단추는 다시 그려지며 사라진다 — 이어 치는 글자·Space·↓가 먹도록 포커스를 돌려 둔다
        (this.highlight >= 0 ? this.listEl : this.inputEl).focus();
      });
    }
  }

  /** Cmd+클릭: 병렬 역본 지정/해제 — 지정되면 삽입·복사에 두 역본이 함께 들어간다 */
  private toggleSecondary(v: Version) {
    if (v === this.version) return;
    this.secondary = this.secondary === v ? null : v;
    this.renderVersionBar();
    this.updateInsertButton();
  }

  private renderList() {
    this.selectAnchor = -1; // 줄 번호가 바뀔 수 있다 — ⇧+클릭의 기준 줄을 잊는다
    this.renderFilterBar(); // 참조 모드에서는 비운다
    if (this.keywordHits) {
      this.renderKeywordList();
      return;
    }
    // 불러온 절이 없으면 손대지 않는다 — 빈 화면의 「최근」 칩·오류 안내를 지우지 않게
    if (!this.loaded) return;
    this.renderToken++; // 단어 검색 목록을 나눠 그리던 예약이 남아 있으면 버린다
    this.listEl.empty();
    this.setListFloor(this.loaded.verses.length);
    this.renderVersionBar(); // 불러온 절 기준 is-empty 갱신
    const multiChapter = this.loaded.verses.some(
      (v) => v.chapter !== this.loaded!.verses[0].chapter,
    );
    // 여러 참조(「요3:16; 롬8:28」)면 줄마다 책 이름까지 — 조각이 바뀌는 자리는 살짝 띄운다
    const multiRef = this.segments.length > 1;
    const segmentStarts = new Set(this.segments.slice(1).map((seg) => seg.verses[0]?.linkTarget));

    this.loaded.verses.forEach((verse, idx) => {
      const text = verse.texts[this.version];
      const row = this.listEl.createDiv({
        cls: `bible-verse-row${this.highlight === idx ? " is-highlighted" : ""}${
          text ? "" : " is-disabled"
        }`,
      });

      row.dataset.idx = String(idx);
      if (multiRef && segmentStarts.has(verse.linkTarget)) row.addClass("is-segment-start");

      const checkbox = row.createEl("input", { type: "checkbox" });
      checkbox.checked = this.selected.has(verse.linkTarget) && !!text;
      checkbox.disabled = !text;
      checkbox.tabIndex = -1;
      // 고르기는 목록의 mousedown이 한다(onListMouseDown) — click이 한 번 더 뒤집지 않게 막는다
      checkbox.addEventListener("click", (e) => e.preventDefault());

      if (multiRef) {
        const book = this.verseRef.get(verse.linkTarget)?.bookName ?? "";
        row.createSpan({
          cls: "bible-verse-ref",
          text: `${book} ${verse.chapter}:${verse.verse}`,
        });
      } else {
        row.createSpan({
          cls: "bible-verse-num",
          text: multiChapter ? `${verse.chapter}:${verse.verse}` : String(verse.verse),
        });
      }
      row.createSpan({
        cls: "bible-verse-text",
        text: text ? text.replace(/\s*\n\s*/g, " ") : `(${this.version} 본문 없음)`,
      });

      this.registerHover(row, verse.linkTarget);
    });
    this.updateInsertButton();
  }

  /**
   * 키워드 검색 결과 목록(필터를 거친 keywordView) — "책 장:절" 라벨 + 매칭 하이라이트.
   * 완전 일치는 잘리지 않으므로 수백~수천 행이 될 수 있어
   * 청크 단위로 렌더링하고, 선택·하이라이트는 재렌더링 없이 증분 갱신한다.
   */
  private renderKeywordList() {
    this.listEl.empty();
    this.keywordRows = [];
    this.keywordChecks.clear();
    const hits = this.keywordView;
    const token = ++this.renderToken;
    this.updateInsertButton();
    this.setListFloor(Math.max(hits.length, 2));

    if (hits.length === 0 && this.keywordHits && this.keywordHits.length > 0) {
      this.renderFilterEmpty();
      return;
    }

    const CHUNK = 400;
    const renderChunk = (start: number) => {
      if (token !== this.renderToken) return; // 새 렌더가 시작됨 — 이 세대 폐기
      const end = Math.min(start + CHUNK, hits.length);
      for (let i = start; i < end; i++) {
        // 완전 일치(정경 순)가 끝나고 유사(관련성 순)가 시작되는 자리 — keywordRows에는 넣지 않는다
        if (hits[i].tier === "partial" && (i === 0 || hits[i - 1].tier !== "partial")) {
          this.renderTierDivider();
        }
        this.renderKeywordRow(hits[i], i);
      }
      if (end < hits.length) window.setTimeout(() => renderChunk(end), 0);
    };
    renderChunk(0);
  }

  /** 유사 결과 구분선 — 필터는 이미 찾은 유사 결과(상한 안) 안에서 좁혀 본다는 점을 밝힌다 */
  private renderTierDivider() {
    const shown = (this.keywordHits ?? []).filter((h) => h.tier === "partial").length;
    const capped = this.keywordPartialTotal > shown;
    const divider = this.listEl.createDiv({
      cls: "bible-verse-tier-divider",
      text: `일부 단어만 들어 있는 절 · ${capped ? `관련성 상위 ${shown}절` : "관련성 순"}`,
    });
    divider.title = capped
      ? `검색어의 일부 단어만 들어 있는 절 ${this.keywordPartialTotal.toLocaleString()}절 가운데 관련성이 높은 ${shown}절입니다. 범위·권·장 필터는 이 ${shown}절 안에서 좁혀 봅니다.`
      : "검색어의 일부 단어만 들어 있는 절입니다 (관련성 높은 순).";
  }

  /** 필터를 거친 결과가 0줄 — 원인과 되돌리기 버튼 */
  private renderFilterEmpty() {
    const empty = this.listEl.createDiv({ cls: "bible-verse-filter-empty" });
    empty.createSpan({
      text: this.selectedOnly ? "고른 절이 없습니다." : "이 범위에는 결과가 없습니다.",
    });
    const btn = empty.createEl("button", {
      cls: "bible-verse-chip is-toggle",
      text: this.selectedOnly ? "목록으로" : "필터 해제",
    });
    btn.tabIndex = -1;
    btn.addEventListener("click", () => {
      if (this.selectedOnly) {
        this.selectedOnly = false;
        this.refreshKeywordView();
      } else {
        this.applyKeywordFilter(NO_FILTER);
      }
    });
  }

  // ── 단어 검색 결과 필터 (범위 › 권 › 장) ─────────────────

  /** 필터·모아 보기 상태로 keywordView를 다시 계산하고 막대·목록·컨텍스트를 그린다 (다시 검색하지 않음) */
  private refreshKeywordView() {
    const hits = this.keywordHits ?? [];
    this.keywordView = this.selectedOnly
      ? hits.filter((h) => this.selected.has(h.entry.linkTarget))
      : applyFilter(hits, this.filter);
    this.highlight = -1;
    this.renderList();
    this.renderContext();
    // 누른 칩은 다시 그려지며 사라진다 — 포커스를 입력창 존으로 돌려 ↓·타이핑이 바로 이어지게
    this.inputEl.focus();
  }

  /** 칩 클릭 — 선택(체크)은 그대로 두고 보기만 바꾼다 */
  private applyKeywordFilter(next: ResultFilter) {
    if (!this.keywordHits) return;
    this.filter = next;
    this.selectedOnly = false;
    this.refreshKeywordView();
  }

  /**
   * 필터 막대 — 1줄 범위(전체·구약·신약) + 「모든 단어만」 + (선택 N), 2줄 권, 권을 고르면 3줄 장.
   * 칩 숫자는 그 칩을 눌렀을 때 나오는 줄 수다(각 칩은 자기 차원만 빼고 나머지 필터를 반영해 센다).
   * 결과가 1절 이하이고 걸린 필터도 없으면 그리지 않는다(참조 모드·0건 포함).
   */
  private renderFilterBar() {
    if (this.bookView) return; // 책 설교 목록의 「기준」 줄이 이 자리를 쓴다
    this.filterEl.empty();
    const hits = this.keywordHits;
    if (!hits) {
      this.renderChapterNav(); // 참조 하나를 보고 있으면 「장」 줄
      return;
    }
    if (hits.length < 2 && !isFiltered(this.filter) && !this.selectedOnly) return;
    const f = this.filter;
    const facets = facetCounts(hits, f);
    // 모아 보기 중에는 필터가 잠시 빠져 있다는 표시로 흐리게 (누르면 모아 보기를 끝내고 그 필터로)
    this.filterEl.toggleClass("is-picking", this.selectedOnly);

    const top = this.filterRow("범위");
    this.filterChip(top, "전체", facets.total, !f.testament, selectTestament(f, null));
    for (const t of ["구약", "신약"] as const) {
      this.filterChip(top, t, facets.testaments[t], f.testament === t, selectTestament(f, t));
    }
    if (facets.mixedTiers) {
      const exactBtn = this.filterChip(top, "모든 단어만", facets.exact, f.exactOnly, {
        ...f,
        exactOnly: !f.exactOnly,
      });
      exactBtn.addClass("bible-verse-filter-exact");
      exactBtn.title = "검색어의 모든 단어가 들어 있는 절만 보기 (일부 단어만 든 유사 결과 숨김)";
    }
    const picked = this.selectedKeywordEntries().length;
    if (picked > 0 || this.selectedOnly) {
      const btn = top.createEl("button", {
        cls: `bible-verse-chip bible-verse-filter-chip bible-verse-filter-picked${
          this.selectedOnly ? " is-active" : ""
        }`,
      });
      btn.createSpan({ text: "선택" });
      btn.createSpan({ cls: "bible-verse-filter-count", text: picked.toLocaleString() });
      btn.title = this.selectedOnly
        ? "모아 보기 끝내기 — 필터 화면으로"
        : "고른 절만 모아 보기 — 다른 권·장에서 고른 절도 함께 삽입·복사됩니다";
      btn.tabIndex = -1;
      btn.addEventListener("click", () => {
        this.selectedOnly = !this.selectedOnly;
        this.refreshKeywordView();
      });
    }

    const bookRow = this.filterRow("권");
    if (!f.book) {
      const books = this.expandedChips.has("권")
        ? facets.books
        : collapseChips(facets.books, BOOK_CHIPS_INITIAL);
      for (const b of books) {
        this.filterChip(bookRow, b.name, b.count, false, selectBook(f, b.abbrev));
      }
      this.moreChip(bookRow, "권", facets.books.length, BOOK_CHIPS_INITIAL);
      return;
    }

    // 권을 고르면 권 줄은 「‹ 모든 권 + 고른 권」으로 줄고 장 줄이 생긴다
    const allBooks = this.filterChip(bookRow, "‹ 모든 권", null, false, selectBook(f, null));
    allBooks.title = "권 선택 풀기";
    const current = facets.books.find((b) => b.abbrev === f.book);
    const bookCount = current?.count ?? 0;
    const bookBtn = this.filterChip(
      bookRow,
      current?.name ?? f.book,
      bookCount,
      true,
      selectBook(f, f.book),
    );
    bookBtn.createSpan({ cls: "bible-verse-filter-x", text: "✕" });
    bookBtn.title = "권 선택 풀기";

    const chapterRow = this.filterRow("장");
    this.filterChip(chapterRow, "전체", bookCount, f.chapter === null, selectChapter(f, null));
    const chapters = this.expandedChips.has("장")
      ? facets.chapters
      : collapseChips(facets.chapters, CHAPTER_CHIPS_INITIAL, (c) => c.chapter === f.chapter);
    for (const c of chapters) {
      const active = f.chapter === c.chapter;
      this.filterChip(chapterRow, `${c.chapter}장`, c.count, active, selectChapter(f, c.chapter));
    }
    this.moreChip(chapterRow, "장", facets.chapters.length, CHAPTER_CHIPS_INITIAL);
  }

  /** 필터 막대 한 줄 — 왼쪽 라벨 + 칩 자리(칩이 여러 줄로 감겨도 라벨 오른쪽에 맞춰진다) */
  private filterRow(label: string): HTMLElement {
    const row = this.filterEl.createDiv({ cls: "bible-verse-filter-row" });
    row.createSpan({ cls: "bible-verse-context-label bible-verse-filter-label", text: label });
    return row.createDiv({ cls: "bible-verse-filter-chips" });
  }

  /** 필터 칩 — 0건은 흐리게·못 누름(이미 고른 칩은 0이어도 눌러서 풀 수 있게). count가 null이면 숫자 없음 */
  private filterChip(
    parent: HTMLElement,
    label: string,
    count: number | null,
    active: boolean,
    next: ResultFilter,
  ): HTMLButtonElement {
    const btn = parent.createEl("button", { cls: "bible-verse-chip bible-verse-filter-chip" });
    // 모아 보기 중에는 걸린 칩도 강조하지 않는다 — 지금 목록은 필터가 아니라 고른 절이므로
    btn.toggleClass("is-active", active && !this.selectedOnly);
    btn.createSpan({ text: label });
    if (count !== null) {
      btn.createSpan({ cls: "bible-verse-filter-count", text: count.toLocaleString() });
    }
    btn.tabIndex = -1;
    if (count === 0 && !active) btn.disabled = true;
    // 모아 보기 중에 이미 걸린 칩을 누르면 해제가 아니라 그 필터 화면으로 돌아간다
    const target = this.selectedOnly && active ? this.filter : next;
    btn.addEventListener("click", () => this.applyKeywordFilter(target));
    return btn;
  }

  /** 칩이 한도보다 많을 때만 [더보기 (N권)]/[접기] — 숨긴 칩도 전부 닿을 수 있게 (「외 N개」 금지) */
  private moreChip(parent: HTMLElement, unit: "권" | "장", total: number, limit: number) {
    if (total <= limit) return;
    const expanded = this.expandedChips.has(unit);
    const btn = parent.createEl("button", {
      cls: "bible-verse-chip is-toggle",
      text: expanded ? "접기" : `더보기 (${total}${unit})`,
    });
    btn.tabIndex = -1;
    btn.addEventListener("click", () => {
      if (expanded) this.expandedChips.delete(unit);
      else this.expandedChips.add(unit);
      this.renderFilterBar(); // 목록은 그대로 — 막대만 다시 그린다
      (this.highlight >= 0 ? this.listEl : this.inputEl).focus();
    });
  }

  private renderKeywordRow(hit: SearchHit, idx: number) {
    const entry = hit.entry;
    const currentText = entry.texts[this.version];
    const row = this.listEl.createDiv({
      cls: `bible-verse-row${this.highlight === idx ? " is-highlighted" : ""}${
        currentText ? "" : " is-disabled"
      }`,
    });
    this.keywordRows[idx] = row;
    row.dataset.idx = String(idx);

    const checkbox = row.createEl("input", { type: "checkbox" });
    checkbox.checked = this.selected.has(entry.linkTarget) && !!currentText;
    checkbox.disabled = !currentText;
    checkbox.tabIndex = -1;
    // 고르기는 목록의 mousedown이 한다(onListMouseDown) — click이 한 번 더 뒤집지 않게 막는다
    checkbox.addEventListener("click", (e) => e.preventDefault());
    this.keywordChecks.set(entry.linkTarget, checkbox);

    row.createSpan({
      cls: "bible-verse-ref",
      text: `${entry.bookName} ${entry.chapter}:${entry.verse}`,
    });

    const textEl = row.createSpan({ cls: "bible-verse-text" });
    if (hit.version === this.version && currentText) {
      this.appendHighlighted(textEl, currentText, hit.matchedRanges);
    } else if (currentText) {
      // 다른 역본에서 매칭 — 현재 역본 본문을 보여주고 매칭 역본 뱃지 표시
      textEl.setText(currentText);
      row.createSpan({ cls: "bible-verse-badge", text: `${hit.version} 일치` });
    } else {
      // 현재 역본 본문 없음 — 매칭된 역본 본문을 대신 표시 (삽입은 불가)
      this.appendHighlighted(textEl, entry.texts[hit.version] ?? "", hit.matchedRanges);
      row.createSpan({ cls: "bible-verse-badge", text: `${hit.version} 본문` });
    }

    this.registerHover(row, entry.linkTarget);
  }

  // ── 절 고르기: 클릭 · ⇧+클릭(사이 모두) · 끌어서 여러 줄 ──────

  /** 지금 목록의 idx번째 절 (단어 검색이면 필터를 거친 순서) */
  private listVerse(idx: number): { linkTarget: string; texts: Partial<Record<Version, string>> } | undefined {
    return this.keywordHits ? this.keywordView[idx]?.entry : this.loaded?.verses[idx];
  }

  /** idx번째 줄의 화면 요소 — 아직 그리지 않은 줄(청크)은 null */
  private listRow(idx: number): HTMLElement | null {
    if (this.keywordHits) return this.keywordRows[idx] ?? null;
    const el = this.listEl.children[idx];
    return el instanceof HTMLElement ? el : null;
  }

  private rowIndexOf(target: EventTarget | null): number {
    const row = target instanceof HTMLElement ? target.closest<HTMLElement>(".bible-verse-row") : null;
    const idx = row?.dataset.idx;
    return idx === undefined ? -1 : Number(idx);
  }

  /** 줄 하나를 고르거나 푼다 — 본문 없는 줄은 건드리지 않고, 화면은 그 줄의 체크박스만 고친다 */
  private setRowSelected(idx: number, on: boolean) {
    const verse = this.listVerse(idx);
    if (!verse || !verse.texts[this.version]) return;
    if (on) this.selected.add(verse.linkTarget);
    else this.selected.delete(verse.linkTarget);
    const check = this.listRow(idx)?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (check) check.checked = on;
  }

  private setRangeSelected(from: number, to: number, on: boolean) {
    for (let i = Math.min(from, to); i <= Math.max(from, to); i++) this.setRowSelected(i, on);
  }

  /** 하이라이트 줄 옮기기 — 다시 그리지 않고 표시만 */
  private setHighlight(idx: number) {
    if (this.keywordHits) {
      this.setKeywordHighlight(idx);
      return;
    }
    if (this.highlight >= 0) this.listRow(this.highlight)?.removeClass("is-highlighted");
    this.highlight = idx;
    if (idx >= 0) this.listRow(idx)?.addClass("is-highlighted");
  }

  /**
   * 줄을 누르면 고르기/풀기, ⇧를 누른 채면 마지막으로 누른 줄부터 여기까지를 그 줄과 같은 상태로.
   * 누른 채 끌면(onListMouseOver) 지나가는 줄이 모두 처음 누른 줄과 같은 상태가 된다.
   */
  private onListMouseDown(e: MouseEvent) {
    if (e.button !== 0) return;
    const idx = this.rowIndexOf(e.target);
    const verse = idx >= 0 ? this.listVerse(idx) : undefined;
    if (!verse || !verse.texts[this.version]) return;
    e.preventDefault(); // 끄는 동안 글자가 선택되지 않게 — 포커스는 직접 옮긴다(Space·Cmd+A가 목록에서 듣는다)
    this.listEl.focus();

    let on: boolean;
    const anchor = e.shiftKey ? this.listVerse(this.selectAnchor) : undefined;
    if (anchor) {
      on = this.selected.has(anchor.linkTarget);
      this.setRangeSelected(this.selectAnchor, idx, on);
    } else {
      on = !this.selected.has(verse.linkTarget);
      this.setRowSelected(idx, on);
      this.selectAnchor = idx;
    }
    this.setHighlight(idx);
    this.updateInsertButton();
    this.dragSelect = { on, last: idx };
    this.modalEl.win.addEventListener("mouseup", this.onDragMouseUp, true);
  }

  private onListMouseOver(e: MouseEvent) {
    const drag = this.dragSelect;
    if (!drag) return;
    if ((e.buttons & 1) === 0) {
      this.endDragSelect(true); // 창 밖에서 단추를 놓았다
      return;
    }
    const idx = this.rowIndexOf(e.target);
    if (idx < 0 || idx === drag.last) return;
    this.setRangeSelected(drag.last, idx, drag.on);
    drag.last = idx;
    this.setHighlight(idx);
    this.updateInsertButton();
  }

  private onDragMouseUp = () => this.endDragSelect(true);

  /** 고르기 끝 — 고른 수(선택 N 칩)와 하이라이트 절의 관련구절·인용한 설교를 한 번만 다시 그린다 */
  private endDragSelect(refresh: boolean) {
    if (!this.dragSelect) return;
    this.dragSelect = null;
    this.modalEl.win.removeEventListener("mouseup", this.onDragMouseUp, true);
    if (!refresh) return;
    if (this.keywordHits) this.renderFilterBar();
    this.renderContext();
  }

  /** 키워드 모드 하이라이트 이동 — 전체 재렌더링 없이 클래스만 갱신 */
  private setKeywordHighlight(idx: number) {
    if (this.highlight >= 0) this.keywordRows[this.highlight]?.removeClass("is-highlighted");
    this.highlight = idx;
    if (idx >= 0) this.keywordRows[idx]?.addClass("is-highlighted");
  }

  /** matchedRanges 구간을 <span class="bible-verse-match">로 감싸 하이라이트 */
  private appendHighlighted(
    el: HTMLElement,
    text: string,
    ranges: Array<[number, number]>,
  ) {
    let pos = 0;
    for (const [start, end] of ranges) {
      if (start > pos) el.appendText(text.slice(pos, start));
      el.createSpan({ cls: "bible-verse-match", text: text.slice(start, end) });
      pos = end;
    }
    if (pos < text.length) el.appendText(text.slice(pos));
  }

  // ── 인라인 미리보기 ────────────────────────────────────

  /**
   * 칩 클릭 시 모달 안 우측 패널에 노트 내용을 렌더링한다.
   * [열기]로만 실제 이동하고, 미리보기 안의 위키링크 클릭은 연쇄 미리보기로 이어진다.
   * fromNav=true면 뒤로가기 복귀라 히스토리에 push하지 않는다.
   */
  private async openPreview(opts: PreviewOpts, fromNav = false) {
    if (!fromNav) this.pushNav();
    this.currentPreview = opts;
    this.citeCurrent = null;
    this.syncCitingActive();
    const { file, title, heading, searchInput, highlightPaths } = opts;
    this.previewEl.empty();
    this.previewEl.addClass("is-open");
    this.modalEl.addClass("bible-verse-modal-expanded");
    this.previewOpen = true;

    const header = this.previewEl.createDiv({ cls: "bible-verse-preview-header" });
    // 본문 컨테이너는 헤더 다음에 미리 만들어 둔다 — [열기]가 인용 블록의 인접 헤딩을 찾을 때 참조
    const body = this.previewEl.createDiv({ cls: "bible-verse-preview-body" });
    const backBtn = header.createEl("button", {
      cls: "bible-verse-preview-back",
      text: "←",
    });
    backBtn.title = "이전 화면으로";
    backBtn.tabIndex = -1;
    backBtn.addEventListener("click", () => this.goBack());
    header.createSpan({ cls: "bible-verse-preview-title", text: title });
    const actions = header.createDiv({ cls: "bible-verse-preview-actions" });
    // 인용 위치 배지·이동 버튼 자리 — 본문 렌더 후 renderCiteNav가 채운다 (빈 채로 두면 CSS로 숨김)
    const citeNav = actions.createDiv({ cls: "bible-verse-cite-nav" });
    if (searchInput) {
      const searchBtn = actions.createEl("button", { text: "검색" });
      searchBtn.addEventListener("click", () => {
        this.pushNav(); // 미리보기 → 검색 전환도 뒤로가기로 복귀 가능
        this.closePreview();
        this.inputEl.value = searchInput;
        void this.runSearch();
        this.inputEl.focus();
      });
    }
    const openBtn = actions.createEl("button", { text: "열기", cls: "mod-cta" });
    openBtn.addEventListener("click", () => {
      // 주석은 pericope 헤딩으로, 인용한 설교는 현재 인용 블록의 인접 헤딩으로 (없으면 파일 맨 위)
      const sub = heading ?? nearestHeadingFor(this.app, body, this.citeCurrent, file);
      const linktext = sub ? `${file.path}#${sub}` : file.path;
      void this.app.workspace.openLinkText(linktext, "", true);
      this.close();
    });
    const closeBtn = actions.createEl("button", { text: "✕" });
    closeBtn.title = "미리보기 닫기 (Esc)";
    closeBtn.setAttribute("aria-label", "미리보기 닫기");
    closeBtn.addEventListener("click", () => this.dismissPreview());

    // 앞 미리보기의 렌더 자식은 떼어 낸다 — 링크를 따라가며 여러 노트를 봐도 쌓이지 않게
    if (this.previewChild) this.previewComponent.removeChild(this.previewChild);
    const child = (this.previewChild = this.previewComponent.addChild(new Component()));

    let md = stripFrontmatter(await this.app.vault.cachedRead(file));
    if (this.currentPreview !== opts) return;
    if (heading) md = extractHeadingSection(md, heading);

    await MarkdownRenderer.render(this.app, md, body, file.path, child);
    // 렌더 중 다른 미리보기가 시작됐으면(칩 연타·뒤로가기) 이 body는 이미 분리된 상태
    if (this.currentPreview !== opts) return;

    if (highlightPaths && highlightPaths.length > 0) {
      const blocks = markCitations(this.app, body, file.path, highlightPaths);
      renderCiteNav(this.app, citeNav, body, blocks, file, highlightPaths, {
        onCurrent: (block) => (this.citeCurrent = block),
      });
    } else if (opts.bookCite) {
      // 책 이름으로 찾은 설교 — 그 책 절 노트 링크와 글자 표기를 모두 강조 (설교 성경 지도와 같다)
      const abbrev = opts.bookCite;
      const name = formatBookName(abbrev);
      const paths = this.data.versePathsLinkedFrom(file.path, abbrev);
      const blocks = markCitations(
        this.app,
        body,
        file.path,
        paths,
        bookMentionPattern(abbrev) ?? undefined,
      );
      renderCiteNav(this.app, citeNav, body, blocks, file, paths, {
        label: `${name} 인용`,
        missingHint: `본문에서 ${name} 구절 링크나 표기(예: ${abbrev} 1:1, ${name} 1장)를 찾지 못했습니다 — 파일 이름이나 속성의 본문으로 이 책 설교에 들어 있습니다`,
        propertyHint: `본문에는 없고 노트 속성(예: 성경구절)에만 ${name} 구절 링크가 있습니다`,
        onCurrent: (block) => (this.citeCurrent = block),
      });
    }

    // 미리보기 안의 위키링크 → 연쇄 미리보기 (모달을 떠나지 않음)
    body.addEventListener("click", (e) => {
      const anchor = (e.target as HTMLElement).closest("a.internal-link");
      if (!anchor) return;
      e.preventDefault();
      e.stopPropagation();
      const href = anchor.getAttribute("data-href") ?? anchor.getAttribute("href");
      if (!href) return;
      const linkpath = href.split("#")[0];
      const target = this.app.metadataCache.getFirstLinkpathDest(linkpath, file.path);
      if (!target) return;
      // ⌘/Ctrl+클릭 = 미리보기를 거치지 않고 새 탭으로 (소제목 링크면 그 자리로).
      // 노트가 아닌 파일(PDF·그림 등)은 글로 읽어 보여 줄 수 없으니 언제나 새 탭으로 연다
      if (target.extension !== "md" || (e as MouseEvent).metaKey || (e as MouseEvent).ctrlKey) {
        void this.app.workspace.openLinkText(href, file.path, true);
        this.close();
        return;
      }
      const ref = parseLinkTarget(target.basename);
      void this.openPreview({
        file: target,
        title: ref ? formatReference(ref) : target.basename,
        searchInput: ref ? `${ref.abbrev}${ref.chapter}:${ref.verseStart}` : undefined,
        rowPath: opts.rowPath,
      });
    });
  }

  private closePreview() {
    this.previewEl.empty();
    this.previewEl.removeClass("is-open");
    this.modalEl.removeClass("bible-verse-modal-expanded");
    this.previewOpen = false;
    this.currentPreview = null;
    this.citeCurrent = null;
    if (this.previewChild) {
      this.previewComponent.removeChild(this.previewChild);
      this.previewChild = null;
    }
    this.syncCitingActive();
  }

  /** Cmd 호버 시 옵시디언 페이지 미리보기 (hover-editor 설치 시 그쪽으로 연동) */
  private registerHover(el: HTMLElement, linktext: string) {
    el.addEventListener("mouseover", (event) => {
      this.app.workspace.trigger("hover-link", {
        event,
        source: "a4p-bible-verse",
        hoverParent: this,
        targetEl: el,
        linktext,
        sourcePath: "",
      });
    });
  }

  /** 하이라이트된 절(없으면 첫 절)의 관련구절·평행본문 칩 + 주석 + 연구 자료 + 인용한 설교 줄 */
  private renderContext() {
    this.contextEl.empty();
    if (this.keywordHits) {
      const hit = this.keywordView[Math.max(this.highlight, 0)];
      if (hit) void this.renderKeywordContext(hit);
      return;
    }
    if (!this.loaded || this.loaded.verses.length === 0) return;

    const verse = this.loaded.verses[Math.max(this.highlight, 0)] ?? this.loaded.verses[0];
    this.renderContextFor(verse);
  }

  /**
   * 키워드 모드: 인덱스에는 frontmatter(관련구절 등)가 없으므로
   * 하이라이트된 절 하나만 lazy 로드해 컨텍스트를 채운다 (1파일, ~1ms).
   */
  private async renderKeywordContext(hit: SearchHit) {
    const ref = parseLinkTarget(hit.entry.linkTarget);
    if (!ref) return;
    const outcome = await this.data.loadVerses(ref);
    // 하이라이트가 이미 다른 절로 이동했거나 필터·검색이 바뀌었으면 폐기
    const current = this.keywordHits ? this.keywordView[Math.max(this.highlight, 0)] : undefined;
    if (current !== hit) return;
    if (!outcome.ok || !outcome.result.verses[0]) return;
    const verse = outcome.result.verses[0];
    this.citing = this.data.citingNotes([verse.path ?? ""]);
    this.research = this.data.researchNotes([verse.path ?? ""]);
    this.contextEl.empty();
    this.renderContextFor(verse);
  }

  private renderContextFor(verse: VerseData) {
    const chipRow = (label: string, targets: string[], onClick: (t: string) => void) => {
      if (targets.length === 0) return;
      const row = this.contextEl.createDiv({ cls: "bible-verse-context-row" });
      row.createSpan({ cls: "bible-verse-context-label", text: label });
      for (const target of targets) {
        const btn = row.createEl("button", { cls: "bible-verse-chip" });
        const ref = parseLinkTarget(target);
        btn.setText(ref ? formatReference(ref) : target);
        btn.tabIndex = -1;
        this.registerHover(btn, target);
        btn.addEventListener("click", () => onClick(target));
      }
    };

    // 칩 클릭 = 모달 안 미리보기. 실제 이동은 미리보기의 [열기], 검색 전환은 [검색] 버튼.
    const previewTarget = (target: string) => {
      const ref = parseLinkTarget(target);
      const file = this.app.metadataCache.getFirstLinkpathDest(target, "");
      if (!file) {
        // 노트가 없으면(비정규 링크) 검색 전환으로 폴백
        // (미리보기가 열려 있으면 runSearch가 push하므로 여기선 목록 상태만 기록)
        if (!this.previewOpen) this.pushNav();
        this.inputEl.value = ref ? `${ref.abbrev}${ref.chapter}:${ref.verseStart}` : target;
        void this.runSearch();
        this.inputEl.focus();
        return;
      }
      void this.openPreview({
        file,
        title: ref ? formatReference(ref) : file.basename,
        searchInput: ref ? `${ref.abbrev}${ref.chapter}:${ref.verseStart}` : undefined,
      });
    };

    chipRow("관련구절", verse.related ?? [], previewTarget);
    chipRow("평행본문", verse.parallel ?? [], previewTarget);

    // 주석: 하이라이트된 절이 속한 장 통합주석의 pericope 헤딩으로 딥링크
    const commentary = this.data.findCommentary(
      verse.linkTarget.match(/^[가-힣]+/)?.[0] ?? "",
      verse.chapter,
      verse.verse,
    );
    if (commentary) {
      const row = this.contextEl.createDiv({ cls: "bible-verse-context-row" });
      row.createSpan({ cls: "bible-verse-context-label", text: "주석" });
      const btn = row.createEl("button", { cls: "bible-verse-chip is-note" });
      btn.setText(commentary.label);
      btn.tabIndex = -1;
      const linktext = commentary.heading
        ? `${commentary.path}#${commentary.heading}`
        : commentary.path;
      this.registerHover(btn, linktext);
      btn.addEventListener("click", () => {
        const file = this.app.vault.getAbstractFileByPath(commentary.path);
        if (!(file instanceof TFile)) return;
        void this.openPreview({
          file,
          title: commentary.label,
          heading: commentary.heading,
        });
      });
    }

    this.renderResearchRow(verse);
    this.renderCitingRow(verse);
  }

  /**
   * 인용 위치를 강조할 절 노트 경로 — 참조 모드 = 범위 전체, 키워드 모드 = 선택한 1절.
   * citingNotes·researchNotes 판정과 같은 집합이라, 목록에 떴으면 이 중 하나로 가는 링크가 있다.
   */
  private highlightPathsFor(verse: VerseData): string[] {
    return (this.loaded?.verses ?? [verse]).map((v) => v.path).filter((p): p is string => !!p);
  }

  /** 인용한 설교·연구 자료 줄·칩 클릭 — 미리보기에서 검색 구절의 인용 위치를 보여 준다 */
  private previewCitation(path: string, verse: VerseData) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    // ⌥↑↓로 옆 노트로 넘길 때는 지금 미리보기를 바꿔 끼운다 — 따라 들어간 링크 기록도 걷어, Esc 한 번에 목록으로
    const replace = this.stepping && this.previewOpen;
    if (replace) {
      while (this.navStack[this.navStack.length - 1]?.kind === "preview") this.navStack.pop();
      this.updateBackButton();
    }
    void this.openPreview(
      { file, title: file.basename, highlightPaths: this.highlightPathsFor(verse), rowPath: path },
      replace,
    );
  }

  /** 줄·칩 클릭 — 미리보기, ⌘/Ctrl+클릭이면 새 탭으로 바로 */
  private onNoteClick(e: MouseEvent, path: string, verse: VerseData) {
    if (e.metaKey || e.ctrlKey) {
      void this.app.workspace.openLinkText(path, "", true);
      this.close();
      return;
    }
    this.previewCitation(path, verse);
  }

  /**
   * 인용한 설교·연구 자료의 이전·다음 노트를 미리보기로 (⌥↑ ⌥↓) — 마우스를 왼쪽 목록으로 옮기지 않고
   * 여러 설교를 차례로 훑는다. 미리보기가 닫혀 있으면 첫(마지막) 노트부터, 목록 끝에서는 멈춘다.
   * [더보기]로 접힌 줄은 펼친 뒤에 닿는다.
   */
  private stepNote(dir: 1 | -1) {
    // 책 설교 목록(목록 자리)과 인용한 설교 · 연구 자료(아래 칸) — 화면에 보이는 순서
    const rows = Array.from(this.contentEl.querySelectorAll<HTMLElement>(NOTE_ROW_SELECTOR));
    if (rows.length === 0) return;
    const current = this.currentPreview?.rowPath;
    const idx = current ? rows.findIndex((r) => r.dataset.path === current) : -1;
    const next = idx < 0 ? (dir > 0 ? 0 : rows.length - 1) : idx + dir;
    if (next < 0 || next >= rows.length) return;
    this.stepping = true;
    try {
      rows[next].click();
    } finally {
      this.stepping = false;
    }
    rows[next].scrollIntoView({ block: "nearest" });
  }

  /**
   * 넘겨 볼 노트(줄·펼친 칩)가 둘 이상이면 첫 목록 머리줄 오른쪽에 단축키 안내를 한 번만 단다.
   * 목록을 다시 그릴 때마다(더보기·묶음 펼침) 불러 맞춘다.
   */
  private renderStepHint() {
    if (Platform.isMobile) return;
    const existing = this.contextEl.querySelector(".bible-verse-citing-hint");
    const enough = this.contextEl.querySelectorAll(NOTE_ROW_SELECTOR).length >= 2;
    if (existing || !enough) {
      if (existing && !enough) existing.remove();
      return;
    }
    const head = this.contextEl.querySelector<HTMLElement>(".bible-verse-citing-head");
    if (!head) return;
    const hint = head.createSpan({ cls: "bible-verse-citing-hint", text: `${STEP_KEYS} 넘겨 보기` });
    hint.title = "미리보기를 연 채 이전·다음 노트로 넘깁니다 · ⌘/Ctrl+클릭은 새 탭으로 열기";
  }

  /**
   * 연구 자료 — 연구 자료 폴더에서 검색 구절을 링크한 노트. 줄 모양은 인용한 설교와 같고(날짜 · 분류 ·
   * 제목 · 본문), 위 노트(견해 지도)가 링크한 하위 폴더 노트(원문 발췌)는 그 줄 아래 「원문 발췌 20 ▸」로
   * 접어 두었다가 누르면 칩으로 펼친다. 찾은 노트는 전부 닿을 수 있어야 한다(숨김 없음) — 위 노트가
   * CITING_INITIAL보다 많을 때만 [더보기]. 펼침 상태는 모달이 열려 있는 동안 유지된다.
   */
  private renderResearchRow(verse: VerseData) {
    if (this.research.length === 0) return;
    const root = this.data.researchRootPath();
    const colors = this.groupColors(root);
    // 이 구절을 많이 링크한(많이 다룬) 노트 먼저, 같으면 최신순
    const items = this.research.map((it) => ({
      path: it.path,
      hits: it.hits,
      meta: this.noteMeta(it.path, RESEARCH_DATE_KEYS),
      // 분류 = 연구 자료 폴더 아래 첫 폴더 (바로 아래 노트는 빈칸)
      group: sermonGroup(it.path, root),
      bundles: groupChildren(it.path, it.children, root).map((g) => {
        const labels = chipLabels(g.paths.map((p) => this.noteMeta(p, RESEARCH_DATE_KEYS).title));
        const chips = g.paths
          .map((path, i) => ({ path, label: labels[i] }))
          .sort((a, b) => a.label.localeCompare(b.label, "ko"));
        return { key: `${it.path}\n${g.label}`, label: g.label, chips };
      }),
    }));
    items.sort((a, b) => b.hits - a.hits || compareSermons(a, b));
    const hasGroups = items.some((it) => it.group);
    // 머리줄 요약 — 묶인 노트의 묶음별 합계 (연구 자료 1편 · 원문 발췌 20)
    const bundleTotals = new Map<string, number>();
    for (const it of items) {
      for (const b of it.bundles) {
        bundleTotals.set(b.label, (bundleTotals.get(b.label) ?? 0) + b.chips.length);
      }
    }
    const summary = Array.from(bundleTotals, ([label, n]) => ` · ${label} ${n}`).join("");

    const section = this.contextEl.createDiv({ cls: "bible-verse-citing bible-verse-research" });
    const fill = () => {
      section.empty();
      const collapsible = items.length > CITING_INITIAL;
      const expanded = collapsible && this.researchExpanded;
      const shown = collapsible && !expanded ? items.slice(0, CITING_INITIAL) : items;
      // 펼친 묶음·더보기가 있으면 목록 안에서 스크롤 (모달이 화면 밖으로 늘어나지 않게)
      section.toggleClass(
        "is-expanded",
        expanded || shown.some((it) => it.bundles.some((b) => this.researchOpen.has(b.key))),
      );

      const head = section.createDiv({ cls: "bible-verse-citing-head" });
      head.createSpan({
        cls: "bible-verse-context-label",
        text: `연구 자료 ${items.length}편${summary}`,
      });

      const list = section.createDiv({
        cls: `bible-verse-citing-list${hasGroups ? "" : " is-flat"}`,
      });
      for (const it of shown) {
        this.noteRow(list, it, hasGroups ? colors : null, (e) => this.onNoteClick(e, it.path, verse));

        // 이 노트가 링크한 하위 폴더 노트 — 묶음마다 「원문 발췌 20 ▸」, 펼치면 그 아래 줄에 칩
        for (const b of it.bundles) {
          const open = this.researchOpen.has(b.key);
          const sub = list.createDiv({ cls: "bible-verse-research-sub" });
          const bundleEl = sub.createDiv({ cls: "bible-verse-research-bundle" });
          const toggle = bundleEl.createEl("button", {
            cls: "bible-verse-chip is-toggle",
            text: `${b.label} ${b.chips.length} ${open ? "▾" : "▸"}`,
          });
          toggle.tabIndex = -1;
          toggle.title = open ? "접기" : `${b.label} ${b.chips.length}개 펼치기`;
          toggle.addEventListener("click", () => {
            if (open) this.researchOpen.delete(b.key);
            else this.researchOpen.add(b.key);
            fill();
          });
          if (!open) continue;
          const chipsEl = bundleEl.createDiv({ cls: "bible-verse-research-chips" });
          for (const c of b.chips) {
            const chip = chipsEl.createEl("button", {
              cls: "bible-verse-chip is-note bible-verse-research-chip",
              text: c.label,
            });
            chip.dataset.path = c.path;
            chip.title = c.path;
            chip.tabIndex = -1;
            this.registerHover(chip, c.path);
            chip.addEventListener("click", (e) => this.onNoteClick(e, c.path, verse));
          }
        }
      }
      this.syncCitingActive();

      if (collapsible) {
        const toggle = section.createEl("button", {
          cls: "bible-verse-chip is-toggle",
          text: expanded ? "접기" : "더보기",
        });
        toggle.tabIndex = -1;
        toggle.addEventListener("click", () => {
          this.researchExpanded = !this.researchExpanded;
          fill();
        });
      }
      this.renderStepHint();
    };
    fill();
  }

  /**
   * 인용한 설교 — 최신순 목록(날짜 · 부서 · 제목 · 본문 열 맞춤). 찾은 노트는 전부 닿을 수 있어야 한다
   * ("외 N개"로 숨기지 않음). CITING_INITIAL보다 많을 때만 앞부분 뒤에 [더보기], 펼치면 [접기].
   * 날짜·본문은 파일명에서(sermon-meta), 부서는 설교 폴더 바로 아래 폴더. 버튼은 이 목록만 다시 그린다.
   */
  private renderCitingRow(verse: VerseData) {
    if (this.citing.length === 0) return;
    const root = normalizeFolderPath(this.plugin.settings.sermonFolder);
    const colors = this.groupColors(root);
    // 부서: 설교 폴더 아래 분류 폴더 → 파일명 날짜 뒤 부서 표시 → 없으면 빈칸
    const items = this.citing
      .map((path) => {
        const meta = this.noteMeta(path, SERMON_DATE_KEYS);
        return { path, meta, group: sermonGroup(path, root) ?? meta.dept };
      })
      .sort(compareSermons);
    const hasGroups = items.some((it) => it.group);
    const counts = new Map<string, number>();
    for (const it of items) if (it.group) counts.set(it.group, (counts.get(it.group) ?? 0) + 1);

    const section = this.contextEl.createDiv({ cls: "bible-verse-citing" });
    const fill = () => {
      section.empty();
      const collapsible = items.length > CITING_INITIAL;
      const expanded = collapsible && this.citingExpanded;
      section.toggleClass("is-expanded", expanded);

      const head = section.createDiv({ cls: "bible-verse-citing-head" });
      head.createSpan({ cls: "bible-verse-context-label", text: `인용한 설교 ${items.length}편` });
      // 부서가 둘 이상이면 부서별 편수 (목록 배지와 같은 색)
      if (counts.size >= 2) {
        for (const [group, n] of Array.from(counts).sort((a, b) => b[1] - a[1])) {
          this.groupBadge(head, group, colors, `${group} ${n}`);
        }
      }

      const list = section.createDiv({
        cls: `bible-verse-citing-list${hasGroups ? "" : " is-flat"}`,
      });
      for (const it of collapsible && !expanded ? items.slice(0, CITING_INITIAL) : items) {
        this.noteRow(list, it, hasGroups ? colors : null, (e) => this.onNoteClick(e, it.path, verse));
      }
      this.syncCitingActive();

      if (collapsible) {
        const toggle = section.createEl("button", {
          cls: "bible-verse-chip is-toggle",
          text: expanded ? "접기" : "더보기",
        });
        toggle.tabIndex = -1;
        toggle.addEventListener("click", () => {
          this.citingExpanded = !this.citingExpanded;
          fill();
        });
      }
      this.renderStepHint();
    };
    fill();
  }

  /**
   * 인용한 설교·연구 자료 목록의 한 줄 — 날짜 · 부서/분류 배지 · 제목(+꼬리표) · 본문 (subgrid 열 맞춤).
   * colors가 null이면 목록에 배지 열이 없다(is-flat). 클릭 = 미리보기에서 검색 구절의 인용 위치.
   */
  private noteRow(
    list: HTMLElement,
    it: { path: string; meta: SermonMeta; group?: string },
    colors: Map<string, number> | null,
    onClick: (e: MouseEvent) => void,
  ) {
    const row = list.createDiv({ cls: "bible-verse-citing-item" });
    row.dataset.path = it.path;
    row.title = it.path;
    row.createSpan({
      cls: "bible-verse-citing-date",
      text: it.meta.date ? formatSermonDate(it.meta.date) : "—",
    });
    if (colors) {
      if (it.group) this.groupBadge(row, it.group, colors);
      else row.createSpan(); // 배지 열 자리
    }
    const title = row.createSpan({ cls: "bible-verse-citing-title" });
    title.createSpan({ cls: "bible-verse-citing-title-text", text: it.meta.title });
    if (it.meta.tag) title.createSpan({ cls: "bible-verse-citing-tag", text: it.meta.tag });
    row.createSpan({ cls: "bible-verse-citing-passage", text: it.meta.passage ?? "" });
    this.registerHover(row, it.path);
    row.addEventListener("click", onClick);
    return row;
  }

  /**
   * 파일명에서 날짜·제목·본문을 읽고, 날짜가 없으면 노트 속성(dateKeys 순서 — 설교는 date·설교일,
   * 연구 노트는 date·created)으로 보충
   */
  private noteMeta(path: string, dateKeys: readonly string[]): SermonMeta {
    const basename = path.split("/").pop()?.replace(/\.md$/, "") ?? path;
    // 수강생마다 이름 규칙이 달라도 목록은 떠야 한다 — 뜻밖의 실패는 이름만 보여 주는 행으로
    try {
      const meta = parseSermonName(basename);
      if (!meta.date) {
        const fm = this.app.metadataCache.getCache(path)?.frontmatter;
        for (const key of dateKeys) {
          meta.date = dateFromProperty(fm?.[key]);
          if (meta.date) break;
        }
      }
      return meta;
    } catch (e) {
      console.error("[a4p-bible-verse] 노트 이름 판독 실패:", path, e);
      return { title: basename };
    }
  }

  /**
   * 폴더 부서 → 색 번호: 설교 폴더 아래 분류 폴더(연도 폴더 안의 분류 포함)의 이름순 자리라
   * 검색마다 바뀌지 않는다. 설교 폴더를 지정하지 않았으면 빈 지도(파일명 부서는 labelColor로).
   */
  private groupColors(root: string): Map<string, number> {
    const colors = new Map<string, number>();
    const base = root ? this.app.vault.getAbstractFileByPath(root) : null;
    if (!(base instanceof TFolder)) return colors;
    const names: string[] = [];
    for (const child of base.children) {
      if (!(child instanceof TFolder)) continue;
      if (!isYearFolder(child.name)) names.push(child.name);
      else for (const sub of child.children) if (sub instanceof TFolder) names.push(sub.name);
    }
    for (const name of names.sort()) {
      const label = groupLabel(name);
      if (!colors.has(label)) colors.set(label, colors.size % GROUP_COLORS);
    }
    return colors;
  }

  private groupBadge(parent: HTMLElement, group: string, colors: Map<string, number>, text = group) {
    const color = colors.get(group) ?? labelColor(group, GROUP_COLORS);
    parent.createSpan({ cls: `bible-verse-citing-group is-c${color}`, text });
  }

  /** 미리보기 중인 설교·연구 자료 줄(과 묶음 칩) 표시 — 미리보기가 바뀌거나 닫히면 따라간다 */
  private syncCitingActive() {
    // 미리보기 안의 링크를 따라가도 처음 누른 줄에 표시가 남는다
    const open = this.currentPreview
      ? (this.currentPreview.rowPath ?? this.currentPreview.file.path)
      : undefined;
    this.contentEl
      .querySelectorAll<HTMLElement>(NOTE_ROW_SELECTOR)
      .forEach((row) => row.toggleClass("is-active", row.dataset.path === open));
  }

  private updateInsertButton() {
    if (!this.editor) {
      this.insertBtnEl.setText("삽입");
      this.insertBtnEl.disabled = true;
      this.insertBtnEl.title = "편집 중인 노트가 없습니다 — 복사만 가능합니다";
      return;
    }
    const verses = this.insertableVerses();
    const count = verses.length;
    this.insertBtnEl.setText(count > 0 ? `${count}절 삽입` : "삽입");
    this.insertBtnEl.disabled = count === 0;
    // 필터로 가려진 줄에서 고른 절도 함께 들어간다 — 숫자만 보고 놀라지 않게
    const visible = this.keywordHits
      ? new Set(this.keywordView.map((h) => h.entry.linkTarget))
      : null;
    const hidden = visible ? verses.filter((v) => !visible.has(v.linkTarget)).length : 0;
    this.insertBtnEl.title = hidden > 0 ? `다른 권·장에서 고른 ${hidden}절 포함` : "";
  }

  /** 삽입 직전 편집기 확인 — 복사 전용 모드면 안내 후 null */
  private requireEditor(): Editor | null {
    if (!this.editor) {
      new Notice("편집 중인 노트가 없어 삽입할 수 없습니다. 복사(Cmd+Shift+C)를 이용해주세요.");
    }
    return this.editor;
  }

  // ── 상태 조작 ─────────────────────────────────────────

  private toggleVerse(linkTarget: string) {
    if (this.selected.has(linkTarget)) this.selected.delete(linkTarget);
    else this.selected.add(linkTarget);
    if (this.keywordHits) {
      // 대형 목록 재렌더링 없이 해당 체크박스만 동기화
      const check = this.keywordChecks.get(linkTarget);
      if (check) check.checked = this.selected.has(linkTarget);
      this.updateInsertButton();
      this.renderFilterBar(); // (선택 N) 숫자
      this.renderContext();
      return;
    }
    this.renderList();
    this.renderContext();
  }

  private setVersion(v: Version) {
    this.version = v;
    sessionVersion = v;
    this.renderVersionBar();
    if (this.keywordHits) {
      // 키워드 매칭은 역본 종속 — 바뀐 역본으로 재검색 (보던 범위·권·장은 그대로)
      this.restoreFilter = { query: this.inputEl.value.trim(), filter: this.filter };
      void this.runSearch();
      return;
    }
    this.renderReferenceStatus();
    this.renderList();
  }

  /** 설정의 등록 역본 이름 (순서 = 버튼·Tab 순서) */
  private names(): string[] {
    return versionNames(this.plugin.settings.versions);
  }

  /** 목록에 없는 역본(설정에서 뺀 뒤 남은 세션 값 등)은 기본 역본 → 첫 항목으로 되돌린다 */
  private resolveVersion(candidate: string | null): Version {
    const names = this.names();
    if (candidate && names.includes(candidate)) return candidate;
    const def = this.plugin.settings.defaultVersion;
    return names.includes(def) ? def : names[0];
  }

  /** 모달 내부 상태만 방어한다 — 설정값 자체는 sanitizeVersionSettings가 보장 */
  private syncVersionState() {
    this.version = this.resolveVersion(this.version);
    if (
      this.secondary &&
      (this.secondary === this.version || !this.names().includes(this.secondary))
    ) {
      this.secondary = null;
    }
  }

  private cycleVersion(dir: 1 | -1) {
    const names = this.names();
    const idx = Math.max(0, names.indexOf(this.version));
    this.setVersion(names[(idx + dir + names.length) % names.length]);
  }

  private moveHighlight(dir: 1 | -1) {
    // 책 설교 목록 — ↓ ↑ 로 설교를 넘겨 본다 (절 목록이 없으므로 ⌥ 없이)
    if (this.bookView) {
      if (dir > 0 || this.previewOpen) this.stepNote(dir);
      return;
    }
    const count = this.keywordHits ? this.keywordView.length : (this.loaded?.verses.length ?? 0);
    if (count === 0) {
      this.moveRecentFocus(dir); // 빈 화면 — 「최근」 칩으로
      return;
    }
    const next = this.highlight + dir;
    if (next < 0) {
      this.focusInput();
      return;
    }
    if (this.keywordHits) {
      this.setKeywordHighlight(Math.min(next, count - 1));
      this.listEl.focus();
      this.renderContext();
      this.keywordRows[this.highlight]?.scrollIntoView({ block: "nearest" });
      return;
    }
    this.highlight = Math.min(next, count - 1);
    this.listEl.focus();
    this.renderList();
    this.renderContext();
    const row = this.listEl.children[this.highlight];
    if (row instanceof HTMLElement) row.scrollIntoView({ block: "nearest" });
  }

  private focusInput() {
    if (this.keywordHits) {
      this.setKeywordHighlight(-1);
    } else {
      this.highlight = -1;
      this.renderList();
    }
    this.inputEl.focus();
    this.inputEl.select();
  }

  private onListKeydown(e: KeyboardEvent) {
    if (e.key === " ") {
      e.preventDefault();
      const verse = this.keywordHits
        ? this.keywordView[this.highlight]?.entry
        : this.loaded?.verses[this.highlight];
      if (verse && verse.texts[this.version]) this.toggleVerse(verse.linkTarget);
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      this.toggleAll();
      return;
    }
    // 글자 키 입력 시 입력창으로 자동 복귀 (Finder 패턴)
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      this.focusInput();
    }
  }

  private toggleAll() {
    if (this.keywordHits) {
      // 지금 보이는 줄(필터)만 더하거나 뺀다 — 다른 권·장에서 고른 절은 그대로
      const visible = this.keywordView.map((h) => h.entry).filter((v) => v.texts[this.version]);
      if (visible.length === 0) return;
      const allSelected = visible.every((v) => this.selected.has(v.linkTarget));
      for (const v of visible) {
        if (allSelected) this.selected.delete(v.linkTarget);
        else this.selected.add(v.linkTarget);
      }
      // 렌더링된 체크박스만 동기화 (미렌더 청크는 생성 시 selected를 반영)
      for (const [linkTarget, check] of this.keywordChecks) {
        check.checked = this.selected.has(linkTarget) && !check.disabled;
      }
      this.updateInsertButton();
      this.renderFilterBar(); // (선택 N) 숫자
      return;
    }
    const items = this.loaded?.verses;
    if (!items) return;
    const insertable = items.filter((v) => v.texts[this.version]);
    const allSelected = insertable.every((v) => this.selected.has(v.linkTarget));
    if (allSelected) this.selected.clear();
    else this.selected = new Set(insertable.map((v) => v.linkTarget));
    this.renderList();
  }

  // ── 삽입 ──────────────────────────────────────────────

  private insertableVerses() {
    if (this.keywordHits) {
      return this.selectedKeywordEntries();
    }
    if (!this.loaded) return [];
    return this.loaded.verses.filter(
      (v) => this.selected.has(v.linkTarget) && v.texts[this.version],
    );
  }

  /** 키워드 모드에서 선택된(+현재 역본 본문이 있는) 절들 — 정경 순 */
  private selectedKeywordEntries(): IndexEntry[] {
    if (!this.keywordHits) return [];
    return this.keywordHits
      .filter((h) => this.selected.has(h.entry.linkTarget) && h.entry.texts[this.version])
      .map((h) => h.entry)
      .sort((a, b) => a.sortKey - b.sortKey);
  }

  /** 인덱스 엔트리 → 삽입용 절 데이터 (각주 정리 설정을 삽입 시점에 적용) */
  private toInsertableEntries(entries: IndexEntry[]): IndexEntry[] {
    if (!this.plugin.settings.stripAnnotations) return entries;
    return entries.map((entry) => {
      const texts = { ...entry.texts };
      for (const key of Object.keys(texts)) {
        texts[key] = stripAnnotations(texts[key]!);
      }
      return { ...entry, texts };
    });
  }

  /** 키워드 결과는 여러 책·장에 걸치므로 책+장 그룹별로 블록을 만들어 이어 붙인다 */
  private formatKeywordBlock(entries: IndexEntry[], kind: "insert" | "plain"): string {
    const groups = groupForInsert(this.toInsertableEntries(entries));
    return groups
      .map((group) => {
        const opts = {
          bookName: group.bookName,
          chapter: group.chapter,
          version: this.version,
          secondaryVersion: this.secondary ?? undefined,
          wholeChapter: false,
          format: this.plugin.settings.insertFormat,
          verseNewline: this.plugin.settings.verseNewline,
        };
        return kind === "plain"
          ? formatPlainVerses(group.verses, opts)
          : formatVerses(group.verses, opts);
      })
      .join("\n");
  }

  /**
   * 참조 결과에서 고른 절 → 삽입용·복사용 글. 조각(참조)마다 블록 하나 — 같은 책 · 같은 장이 연달아 있으면
   * 하나로 합친다(「마5:3,5,7」 → 「마태복음 5:3, 5, 7」). 장 전체를 청해 그 장을 모두 골랐으면 머리줄이 「시편 23편」
   */
  private formatRefBlock(verses: VerseData[], kind: "insert" | "plain"): string {
    const picked = new Set(verses.map((v) => v.linkTarget));
    const segments: RefSegment[] = this.segments.map((seg) => {
      const own = seg.verses.filter((v) => picked.has(v.linkTarget));
      return {
        bookName: seg.ref.bookName,
        chapter: seg.ref.chapter,
        wholeChapter: seg.ref.verseStart === undefined && own.length === seg.verses.length,
        partial: own.length !== seg.verses.length,
        verses: own,
      };
    });
    return formatSegments(
      segments,
      {
        version: this.version,
        secondaryVersion: this.secondary ?? undefined,
        format: this.plugin.settings.insertFormat,
        verseNewline: this.plugin.settings.verseNewline,
      },
      kind,
    );
  }

  private insertSelected(close: boolean) {
    const editor = this.requireEditor();
    if (!editor) return;
    if (this.keywordHits) {
      const entries = this.selectedKeywordEntries();
      if (entries.length === 0) {
        new Notice("삽입할 절이 없습니다. 목록에서 절을 먼저 선택해주세요.");
        return;
      }
      const block = this.formatKeywordBlock(entries, "insert");
      if (!insertBlock(this.app, block, editor)) return;
      this.rememberCurrent();
      if (close) this.close();
      return;
    }
    if (!this.ref || !this.loaded) return;
    const verses = this.insertableVerses();
    if (verses.length === 0) {
      new Notice("삽입할 절이 없습니다.");
      return;
    }
    const block = this.formatRefBlock(verses, "insert");
    if (!insertBlock(this.app, block, editor)) return;
    this.rememberCurrent();
    if (close) this.close();
  }

  /** Cmd+Shift+C: 선택된 절을 플레인 텍스트(콜아웃·wikilink 없음)로 클립보드 복사 */
  private async copySelected() {
    if (this.keywordHits) {
      const entries = this.selectedKeywordEntries();
      if (entries.length === 0) {
        new Notice("복사할 절이 없습니다. 목록에서 절을 먼저 선택해주세요.");
        return;
      }
      await navigator.clipboard.writeText(this.formatKeywordBlock(entries, "plain"));
      this.rememberCurrent();
      new Notice("클립보드에 복사됨 (플레인 텍스트)");
      return;
    }
    if (!this.ref || !this.loaded) return;
    const verses = this.insertableVerses();
    if (verses.length === 0) {
      new Notice("복사할 절이 없습니다.");
      return;
    }
    await navigator.clipboard.writeText(this.formatRefBlock(verses, "plain"));
    this.rememberCurrent();
    new Notice("클립보드에 복사됨 (플레인 텍스트)");
  }

  /** Cmd+Enter: 하이라이트된 절(기본 첫 절) 1개만 삽입하고 모달 유지 — 연속 삽입 모드 */
  private insertHighlighted() {
    const editor = this.requireEditor();
    if (!editor) return;
    if (this.keywordHits) {
      const idx = this.highlight >= 0 ? this.highlight : 0;
      const entry = this.keywordView[idx]?.entry;
      if (!entry) return;
      if (!entry.texts[this.version]) {
        new Notice(`이 절에는 ${this.version} 본문이 없습니다.`);
        return;
      }
      const block = this.formatKeywordBlock([entry], "insert");
      if (!insertBlock(this.app, block, editor)) return;
      this.rememberCurrent();
      new Notice(`${entry.bookName} ${entry.chapter}:${entry.verse} 삽입됨 (${this.version})`);
      this.focusInput();
      return;
    }
    if (!this.ref || !this.loaded) return;
    const idx = this.highlight >= 0 ? this.highlight : 0;
    const verse = this.loaded.verses[idx];
    if (!verse) return;
    if (!verse.texts[this.version]) {
      new Notice(`이 절에는 ${this.version} 본문이 없습니다.`);
      return;
    }
    const block = this.formatRefBlock([verse], "insert");
    if (!insertBlock(this.app, block, editor)) return;
    this.rememberCurrent();
    const bookName = this.verseRef.get(verse.linkTarget)?.bookName ?? this.ref.bookName;
    new Notice(`${bookName} ${verse.chapter}:${verse.verse} 삽입됨 (${this.version})`);
    this.focusInput();
  }
}
