import { App, TFile, TFolder, getLinkpath } from "obsidian";
import { verseFromName, type AtlasInputNote } from "./atlas";
import { dateFromProperty, sermonGroup, type SermonDate } from "./sermon-meta";
import { BOOK_BY_ABBREV, BOOKS, BookInfo, bookByFolderName } from "./books";
import { extractVerseTexts, listQuoteTitles, stripAnnotations } from "./note-parser";
import {
  bookFolderMissingReason,
  buildCommentaryIndex,
  isUnderFolder,
  matchBookFolders,
  normalizeFolderPath,
} from "./paths";
import { ResearchItem, ResearchSource, collectResearch } from "./research";
import { BibleReference, VerseData, Version } from "./types";
import {
  BOOK_SCAN_DEPTH,
  FlatEntry,
  VERSE_FILE_RE,
  VerseFileIndex,
  diagnoseBookFolder,
  formatBookDiagnosis,
  indexVerseFiles,
  nfc,
} from "./verse-files";

/** BibleData가 참조하는 설정 묶음 — 폴더 경로(전부 볼트 루트 기준) + 등록 역본 이름 */
export interface BibleDataSettings {
  otPath: string;
  ntPath: string;
  commentaryPath: string;
  /** 연구 자료 폴더 — 비우면 「연구 자료」 기능 끔 */
  researchPath: string;
  sermonFolder: string;
  /** 설정의 등록 역본 이름 — 검증·표본 확인에서 노트 콜아웃 제목과 대조 */
  versionNames: string[];
}

/** 표본 노트 — 구약 2곳·신약 1곳. 검증·"노트에서 찾기"가 이 노트들의 콜아웃만 읽는다 */
const SAMPLE_NOTES: ReadonlyArray<{ abbrev: string; chapter: number; verse: number }> = [
  { abbrev: "창", chapter: 1, verse: 1 },
  { abbrev: "시", chapter: 23, verse: 1 },
  { abbrev: "요", chapter: 3, verse: 16 },
];

/** detectQuoteTitles 결과 — 표본 노트에서 모은 `[!quote]` 제목과 발견 노트 수 */
export interface QuoteTitleScan {
  titles: Array<{ title: string; found: number }>;
  /** 실제로 읽은 표본 노트 수 (신약만 등록한 볼트는 1) */
  total: number;
  /** 표본을 하나도 못 읽은 이유 (폴더 미설정 등) */
  reason?: string;
}

export interface LoadResult {
  verses: VerseData[];
  /** 범위가 실제 절 수를 넘어 잘렸을 때의 안내 문구 */
  notice?: string;
}

export type LoadOutcome = { ok: true; result: LoadResult } | { ok: false; reason: string };

/** 폴더 아래(하위 폴더 포함)의 마크다운 노트 전부 */
function markdownFilesIn(folder: TFolder): TFile[] {
  const out: TFile[] = [];
  const walk = (f: TFolder) => {
    for (const child of f.children) {
      if (child instanceof TFolder) walk(child);
      else if (child instanceof TFile && child.extension === "md") out.push(child);
    }
  };
  walk(folder);
  return out;
}

/** frontmatter 값("[[롬5_8]]" 문자열 리스트)에서 링크 대상만 추출 */
function extractRefLinks(value: unknown): string[] {
  const arr = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  return arr
    .filter((x): x is string => typeof x === "string")
    .map((s) => s.match(/\[\[([^\]|]+)/)?.[1]?.trim() ?? "")
    .filter(Boolean);
}

/**
 * 볼트의 성경 구절 노트 접근 계층.
 * 인덱스 없이 파일명 규칙으로 O(1) 조회하고, 폴더 매핑·장 절 목록만 캐시한다.
 */
/** 정본 성경 노트 패키지의 절 파일 수 — 동기화 미완료·부분 설치 판별용 소프트 기준 */
const EXPECTED_VERSE_FILES = { 구약: 23_145, 신약: 7_959 } as const;

/** 「요한복음 3:16」 · 「요한복음 3:16-18」 — 빠진 노트 안내용 */
function formatMissing(ref: BibleReference): string {
  const range =
    ref.verseEnd !== undefined && ref.verseEnd !== ref.verseStart
      ? `${ref.verseStart}-${ref.chapterEnd && ref.chapterEnd !== ref.chapter ? `${ref.chapterEnd}:` : ""}${ref.verseEnd}`
      : `${ref.verseStart}`;
  return `${ref.bookName} ${ref.chapter}:${range}`;
}

export class BibleData {
  private folderCache: Map<string, TFolder> | null = null;
  /** 책 약자 → 절 파일 인덱스 (책 폴더 내부 재귀 스캔, lazy) */
  private bookFileCache = new Map<string, VerseFileIndex<TFile>>();
  private duplicateBookFolders: string[] = [];
  /** 설정된 루트 경로가 볼트에 없을 때의 testament별 에러 — folderCache와 같은 세대 */
  private rootErrors = new Map<"구약" | "신약", string>();
  /** `${책이름}|${장}` → 통합주석 노트 경로 */
  private commentaryIndex: Map<string, string> | null = null;

  constructor(
    private app: App,
    private getPaths: () => BibleDataSettings,
  ) {}

  private otPath(): string {
    return normalizeFolderPath(this.getPaths().otPath);
  }

  private ntPath(): string {
    return normalizeFolderPath(this.getPaths().ntPath);
  }

  private commentaryRoot(): string {
    return normalizeFolderPath(this.getPaths().commentaryPath);
  }

  private researchRoot(): string {
    return normalizeFolderPath(this.getPaths().researchPath);
  }

  /** 설정한 연구 자료 폴더 — 미설정·없는 경로면 null */
  private researchFolder(): TFolder | null {
    const root = this.researchRoot();
    if (!root) return null;
    const folder = this.app.vault.getAbstractFileByPath(root);
    return folder instanceof TFolder ? folder : null;
  }

  /**
   * 연구 자료 폴더의 실제 경로(볼트가 돌려준 표기) — 모달이 분류 폴더를 판정할 때 researchNotes와
   * 같은 기준을 쓰도록. 미설정·없는 경로면 빈 값.
   */
  researchRootPath(): string {
    return this.researchFolder()?.path ?? "";
  }

  /** 설정(폴더 경로) 변경 시 호출 */
  invalidate() {
    this.folderCache = null;
    this.bookFileCache.clear();
    this.commentaryIndex = null;
    this.rootErrors.clear();
  }

  /**
   * vault 파일 이벤트 — 성경 루트 하위의 절 파일이면 해당 책 캐시만 무효화.
   * iCloud·OneDrive가 파일을 뒤늦게 내려받는 동안에도 재시작 없이 자동 회복된다.
   */
  handleVaultChange(path: string, isFolder = false): void {
    const bases = [this.otPath(), this.ntPath()].filter(Boolean);
    if (bases.length === 0) return;
    const p = nfc(path);
    if (!bases.some((b) => isUnderFolder(p, nfc(b)) || isUnderFolder(nfc(b), p))) return;
    // 폴더가 생기거나 없어지거나 이름이 바뀌었다(책 폴더를 지우고 다시 넣는 재설치 등) — 잡아 둔 폴더가
    // 옛것일 수 있으니 폴더·절 파일 캐시를 모두 다시 만든다. 드문 일이라 통째로 비워도 된다
    if (isFolder) {
      this.folderCache = null;
      this.bookFileCache.clear();
      this.rootErrors.clear();
      return;
    }
    const m = nfc(path.split("/").pop() ?? "").match(VERSE_FILE_RE);
    if (!m || !BOOK_BY_ABBREV.has(m[1])) return;
    this.bookFileCache.delete(m[1]);
    // 인식된 적 없는 책의 절 파일이 나타나면(책 폴더가 뒤늦게 동기화) 폴더 캐시도 재구축
    if (this.folderCache && !this.folderCache.has(m[1])) this.folderCache = null;
  }

  /** 주석 폴더 경로 변경·주석 파일 변동 시 호출 */
  invalidateCommentary() {
    this.commentaryIndex = null;
  }

  /** 책 약자 → 책 폴더 매핑을 lazy 구축. 실패 시 사용자 안내 문구 반환. */
  private ensureFolderCache(): string | null {
    if (this.folderCache) return null;
    const roots: Array<{ label: "구약" | "신약"; path: string }> = [
      { label: "구약", path: this.otPath() },
      { label: "신약", path: this.ntPath() },
    ];
    if (!roots.some((r) => r.path)) {
      return "성경 폴더가 아직 설정되지 않았습니다. 설정 → A4P 성경구절에서 구약·신약 성경 폴더를 선택해주세요.";
    }
    this.rootErrors.clear();

    // 중간 폴더의 이름·개수와 무관하게 각 루트에서 깊이 3까지 책 폴더를 찾는다.
    // 책 폴더로 확정된 폴더 아래로는 내려가지 않는다 (절 파일 수천 개 스캔 방지).
    // 두 루트가 같거나 겹쳐도 visited로 중복 수집을 막는다.
    const flat: Array<{ path: string; name: string; folder: TFolder }> = [];
    const visited = new Set<string>();
    const walk = (folder: TFolder, depth: number) => {
      if (depth > 3) return;
      for (const child of folder.children) {
        if (!(child instanceof TFolder) || visited.has(child.path)) continue;
        visited.add(child.path);
        flat.push({ path: child.path, name: child.name, folder: child });
        if (!bookByFolderName(child.name)) walk(child, depth + 1);
      }
    };
    let configured = 0;
    for (const r of roots) {
      if (!r.path) continue;
      configured++;
      const base = this.app.vault.getAbstractFileByPath(r.path);
      if (!(base instanceof TFolder)) {
        // 한쪽 경로가 잘못돼도 다른 쪽 성경은 계속 동작해야 한다 — testament별 에러로 보관
        this.rootErrors.set(r.label, `${r.label} 성경 폴더를 찾을 수 없습니다: "${r.path}"`);
        continue;
      }
      walk(base, 1);
    }
    if (this.rootErrors.size === configured) {
      return [...this.rootErrors.values()].join(" ");
    }

    const { byAbbrev, duplicates } = matchBookFolders(flat);
    if (byAbbrev.size === 0) {
      const rootNote = this.rootErrors.size > 0 ? [...this.rootErrors.values()].join(" ") + " " : "";
      return `${rootNote}설정한 성경 폴더 아래에서 책 폴더(01.창세기 …)를 찾지 못했습니다. 성경 노트 패키지를 넣은 폴더를 정확히 선택했는지 확인해주세요.`;
    }

    const byPath = new Map(flat.map((f) => [f.path, f.folder]));
    const cache = new Map<string, TFolder>();
    for (const [abbrev, path] of byAbbrev) cache.set(abbrev, byPath.get(path)!);
    this.folderCache = cache;
    this.duplicateBookFolders = duplicates;
    return null;
  }

  /** TFolder 서브트리를 FlatEntry 목록으로 BFS 평탄화 (verse-files 순수 함수의 입력) */
  private flattenFolder(root: TFolder, maxDepth: number): Array<FlatEntry<TFile>> {
    const out: Array<FlatEntry<TFile>> = [];
    let level: TFolder[] = [root];
    for (let depth = 1; depth <= maxDepth && level.length > 0; depth++) {
      const next: TFolder[] = [];
      for (const f of level) {
        for (const child of f.children) {
          if (child instanceof TFolder) {
            out.push({ name: child.name, depth, isFolder: true });
            next.push(child);
          } else if (child instanceof TFile) {
            out.push({ name: child.name, depth, isFolder: false, file: child });
          }
        }
      }
      level = next;
    }
    return out;
  }

  /**
   * 책의 절 파일 인덱스를 lazy 구축 — 책 폴더 내부를 깊이 제한 재귀로 스캔해
   * 압축 해제 이중 폴더·장별 하위 폴더·NFD 파일명 배치를 흡수한다.
   */
  private ensureBookFiles(abbrev: string): VerseFileIndex<TFile> | null {
    const cached = this.bookFileCache.get(abbrev);
    if (cached) return cached;
    let folder = this.folderCache?.get(abbrev);
    if (!folder) return null;
    // 잡아 둔 폴더가 볼트의 지금 폴더가 아니면(지웠다 다시 넣음) 폴더 캐시를 다시 만든다
    if (this.app.vault.getAbstractFileByPath(folder.path) !== folder) {
      this.folderCache = null;
      this.bookFileCache.clear();
      if (this.ensureFolderCache()) return null;
      folder = (this.folderCache as Map<string, TFolder> | null)?.get(abbrev);
      if (!folder) return null;
    }
    const idx = indexVerseFiles(abbrev, this.flattenFolder(folder, BOOK_SCAN_DEPTH));
    this.bookFileCache.set(abbrev, idx);
    return idx;
  }

  /**
   * 그 절의 노트로 쓰는 파일 — 같은 절이 여러 곳에 있으면(이중 폴더·보관 폴더) 얕은 것 하나.
   * 본문 인덱스가 「이 파일이 그 절의 노트가 맞는가」를 확인할 때 쓴다
   */
  verseFile(abbrev: string, linkTarget: string): TFile | undefined {
    if (this.ensureFolderCache()) return undefined;
    return this.ensureBookFiles(abbrev)?.byLink.get(linkTarget);
  }

  /** 해당 장에 실재하는 절 번호 목록 (정렬됨). 장이 없으면 빈 배열. */
  private chapterVerses(abbrev: string, chapter: number): number[] {
    return this.ensureBookFiles(abbrev)?.chapters.get(chapter) ?? [];
  }

  /** 책의 마지막 장 번호 (없는 장 안내용) */
  private maxChapter(abbrev: string): number {
    return this.ensureBookFiles(abbrev)?.maxChapter ?? 0;
  }

  /**
   * 본문 인덱스 빌드용: 전체 구절 노트 파일을 정경 순(구약→신약, 장→절)으로 열거한다.
   * BOOKS 배열이 정경 순이므로 반환 배열도 정렬 상태다.
   */
  enumerateVerseFiles():
    | { ok: true; files: Array<{ file: TFile; book: BookInfo; chapter: number; verse: number }> }
    | { ok: false; reason: string } {
    const err = this.ensureFolderCache();
    if (err) return { ok: false, reason: err };

    const files: Array<{ file: TFile; book: BookInfo; chapter: number; verse: number }> = [];
    for (const book of BOOKS) {
      const idx = this.ensureBookFiles(book.abbrev);
      if (!idx) continue;
      for (const chapter of [...idx.chapters.keys()].sort((a, b) => a - b)) {
        for (const verse of idx.chapters.get(chapter)!) {
          const file = idx.byLink.get(`${book.abbrev}${chapter}_${verse}`);
          if (file) files.push({ file, book, chapter, verse });
        }
      }
    }
    if (files.length === 0) {
      return { ok: false, reason: "성경 폴더에서 구절 노트를 찾지 못했습니다." };
    }
    return { ok: true, files };
  }

  /** 설정 탭의 구약/신약 폴더 검증 버튼용: 경로·책 폴더 인식·샘플 절 읽기를 점검한다. */
  async validateTestament(testament: "구약" | "신약"): Promise<{ ok: boolean; messages: string[] }> {
    const path = testament === "구약" ? this.otPath() : this.ntPath();
    if (!path) {
      return {
        ok: false,
        messages: [`${testament} 성경 폴더가 아직 설정되지 않았습니다. 폴더를 선택한 뒤 다시 검증해주세요.`],
      };
    }

    this.invalidate();
    const err = this.ensureFolderCache();
    if (err) return { ok: false, messages: [err] };
    // 비차단 캐시 빌드에서 이쪽 루트만 실패했을 수 있다 — 검증 버튼은 정확한 에러를 보여야 함
    const rootError = this.rootErrors.get(testament);
    if (rootError) return { ok: false, messages: [rootError] };

    const cache = this.folderCache!;
    const messages: string[] = [];
    let ok = true;

    const books = BOOKS.filter((b) => b.testament === testament);
    const found = books.filter((b) => cache.has(b.abbrev));
    if (found.length === books.length) {
      messages.push(`✅ ${testament} ${books.length}권 모두 인식됨`);
    } else {
      ok = false;
      const missing = books
        .filter((b) => !cache.has(b.abbrev))
        .map((b) => b.name)
        .join(", ");
      messages.push(
        `⚠️ ${testament} ${books.length}권 중 ${found.length}권 인식 — 누락: ${missing}`,
      );
    }

    // 절 파일 총수 — 동기화 미완료(iCloud·OneDrive 주문형)를 판별하는 가장 강한 신호
    const totalVerses = books.reduce(
      (n, b) => n + (this.ensureBookFiles(b.abbrev)?.byLink.size ?? 0),
      0,
    );
    const expected = EXPECTED_VERSE_FILES[testament];
    if (totalVerses === 0) {
      ok = false;
      messages.push(`⚠️ 책 폴더는 있지만 ${testament} 절 파일이 하나도 보이지 않습니다.`);
      messages.push(
        `📁 iCloud·OneDrive를 사용하시는 경우 폴더 모양만 먼저 만들어지고 파일은 아직 이 기기에 내려받아지지 않았을 수 있습니다. Finder(맥)나 파일 탐색기(윈도우)에서 성경 폴더를 마우스 오른쪽 버튼으로 눌러 "지금 다운로드"(iCloud) 또는 "이 장치에 항상 유지"(OneDrive)를 선택하고, 다운로드가 끝난 뒤 옵시디언을 껐다 켠 후 다시 검증해주세요.`,
      );
    } else if (totalVerses < expected) {
      ok = false;
      const emptyBooks = books
        .filter((b) => (this.ensureBookFiles(b.abbrev)?.byLink.size ?? 0) === 0)
        .map((b) => b.name);
      const emptyNote =
        emptyBooks.length > 0
          ? ` · 절 파일이 없는 책: ${emptyBooks.slice(0, 5).join(", ")}${emptyBooks.length > 5 ? ` 외 ${emptyBooks.length - 5}권` : ""}`
          : "";
      messages.push(
        `⚠️ ${testament} 절 파일 ${totalVerses.toLocaleString("ko-KR")}개 인식 — 예상(약 ${expected.toLocaleString("ko-KR")}개)보다 적습니다. 동기화가 아직 끝나지 않았거나 일부 파일이 빠졌을 수 있습니다${emptyNote}`,
      );
    } else {
      messages.push(`✅ ${testament} 절 파일 ${totalVerses.toLocaleString("ko-KR")}개 인식`);
    }
    const nfdTotal = books.reduce(
      (n, b) => n + (this.bookFileCache.get(b.abbrev)?.nfdFixed ?? 0),
      0,
    );
    if (nfdTotal > 0) {
      messages.push(
        `ℹ️ 일부 파일 이름이 자모가 분리된 형태(NFD)로 저장되어 있었지만 자동으로 보정해 인식했습니다.`,
      );
    }

    if (this.duplicateBookFolders.length > 0) {
      messages.push(
        `⚠️ 같은 책으로 인식되는 폴더가 2개 이상 있습니다 (먼저 찾은 폴더 사용): ${this.duplicateBookFolders.join(", ")}`,
      );
    }

    const sampleRef =
      testament === "구약"
        ? { abbrev: "창", bookName: "창세기", chapter: 1, verseStart: 1, verseEnd: 1 }
        : { abbrev: "요", bookName: "요한복음", chapter: 3, verseStart: 16, verseEnd: 16 };
    const sampleName = `${sampleRef.abbrev}${sampleRef.chapter}_${sampleRef.verseStart}`;
    const sample = await this.loadVerses(sampleRef);
    if (sample.ok && sample.result.verses[0]) {
      // 등록 역본 목록과 대조 — "ESV를 등록했는데 안 보인다" 류를 여기서 바로 판별
      const texts = sample.result.verses[0].texts;
      const registered = this.getPaths().versionNames;
      const found = registered.filter((n) => texts[n]);
      const missing = registered.filter((n) => !texts[n]);
      const unregistered = Object.keys(texts).filter((t) => !registered.includes(t));
      if (found.length === registered.length) {
        messages.push(
          `✅ 샘플 구절(${sampleName}) 읽기 성공 — 등록 역본 ${registered.length}개 모두 발견`,
        );
      } else if (found.length > 0) {
        ok = false;
        messages.push(
          `⚠️ 샘플 구절(${sampleName}) 읽기 성공 — 등록 역본 ${registered.length}개 중 ${found.length}개 발견 · 없음: ${missing.join(", ")} (노트에 '> [!quote] ${missing[0]}' 콜아웃이 없습니다. 설정 '역본'에서 빼거나 노트에 콜아웃을 넣어주세요)`,
        );
      } else {
        ok = false;
        messages.push(
          `⚠️ ${sampleName}.md를 읽었지만 등록된 역본(${registered.join(", ")}) 콜아웃을 찾지 못했습니다 (노트 형식·역본 이름 확인 필요)`,
        );
      }
      if (unregistered.length > 0) {
        messages.push(
          `ℹ️ 노트에 있지만 등록하지 않은 역본: ${unregistered.join(", ")} — 설정 '역본'의 '노트에서 찾기'로 추가할 수 있습니다.`,
        );
      }
    } else {
      ok = false;
      const cause = sample.ok ? "" : ` — 원인: ${sample.reason}`;
      messages.push(`⚠️ 샘플 구절(${sampleName}.md)을 읽지 못했습니다${cause}`);
      // 절 파일이 아예 없는 경우는 위의 동기화 안내가 이미 원인을 설명한다
      const sampleFolder = cache.get(sampleRef.abbrev);
      if (totalVerses > 0 && sampleFolder) {
        messages.push(
          ...formatBookDiagnosis(
            sampleRef.bookName,
            sampleRef.abbrev,
            diagnoseBookFolder(
              sampleRef.abbrev,
              this.flattenFolder(sampleFolder, BOOK_SCAN_DEPTH + 2),
            ),
          ),
        );
      }
    }

    return { ok, messages };
  }

  /**
   * 설정 탭 "노트에서 찾기"·역본 추가 모달의 표본 확인용 — 표본 노트 3곳의 `[!quote]` 제목을
   * 모은다. 등록 여부는 가리지 않는다(호출자가 거른다). 버튼을 눌렀을 때만 실행되며 부팅 경로에는 없다.
   */
  async detectQuoteTitles(): Promise<QuoteTitleScan> {
    const folderError = this.ensureFolderCache();
    if (folderError) return { titles: [], total: 0, reason: folderError };
    const counts = new Map<string, number>();
    let total = 0;
    for (const { abbrev, chapter, verse } of SAMPLE_NOTES) {
      const file = this.ensureBookFiles(abbrev)?.byLink.get(`${abbrev}${chapter}_${verse}`);
      if (!file) continue;
      let content: string;
      try {
        content = await this.app.vault.cachedRead(file);
      } catch {
        continue;
      }
      total += 1;
      for (const title of listQuoteTitles(content)) {
        counts.set(title, (counts.get(title) ?? 0) + 1);
      }
    }
    if (total === 0) {
      return {
        titles: [],
        total,
        reason:
          "표본 노트(창1_1·시23_1·요3_16)를 찾지 못했습니다 — 위의 성경 폴더 '검증'을 먼저 해주세요.",
      };
    }
    return { titles: [...counts].map(([title, found]) => ({ title, found })), total };
  }

  /** 참조가 가리키는 절들의 본문을 로드한다 (범위 클램프·장 경계 범위 포함). */
  async loadVerses(ref: BibleReference, strip = false): Promise<LoadOutcome> {
    const folderError = this.ensureFolderCache();
    if (folderError) return { ok: false, reason: folderError };

    const folder = this.folderCache!.get(ref.abbrev);
    if (!folder) {
      // 우선순위: 해당 testament 루트 에러(경로 오타) > 미등록 안내 > 일반 문구
      const testament = BOOK_BY_ABBREV.get(ref.abbrev)?.testament;
      const rootError = testament ? this.rootErrors.get(testament) : undefined;
      if (rootError) return { ok: false, reason: rootError };
      return {
        ok: false,
        reason: bookFolderMissingReason(ref.abbrev, ref.bookName, {
          cachedAbbrevs: new Set(this.folderCache!.keys()),
          otPathSet: !!this.otPath(),
          ntPathSet: !!this.ntPath(),
        }),
      };
    }

    const unit = ref.bookName === "시편" ? "편" : "장";
    const available = this.chapterVerses(ref.abbrev, ref.chapter);
    if (available.length === 0) {
      const max = this.maxChapter(ref.abbrev);
      return {
        ok: false,
        reason:
          max === 0
            ? `${ref.bookName}의 구절 노트가 없습니다.`
            : ref.chapter > max
              ? `${ref.bookName}은(는) ${max}${unit}까지 있습니다.`
              : // 뒤 장은 있는데 이 장만 비었다 — 범위 밖이 아니라 노트가 빠진 것
                `${ref.bookName} ${ref.chapter}${unit}의 구절 노트가 볼트에 없습니다 (동기화가 끝나지 않았거나 파일이 빠졌습니다).`,
      };
    }

    let targets: Array<{ chapter: number; verse: number }>;
    let notice: string | undefined;

    if (ref.chapterEnd !== undefined && ref.chapterEnd !== ref.chapter) {
      // 장 경계 범위 (요3:36-4:2)
      targets = [];
      for (let ch = ref.chapter; ch <= ref.chapterEnd; ch++) {
        const chVerses = this.chapterVerses(ref.abbrev, ch);
        if (chVerses.length === 0) {
          const max = this.maxChapter(ref.abbrev);
          return { ok: false, reason: `${ref.bookName}은(는) ${max}${unit}까지 있습니다.` };
        }
        const last = chVerses[chVerses.length - 1];
        let from = 1;
        let to = last;
        if (ch === ref.chapter) {
          if (ref.verseStart! > last) {
            return {
              ok: false,
              reason: `${ref.bookName} ${ch}${unit}은 ${last}절까지 있습니다.`,
            };
          }
          from = ref.verseStart!;
        }
        if (ch === ref.chapterEnd) {
          to = Math.min(ref.verseEnd!, last);
          if (ref.verseEnd! > last) {
            notice = `${ref.bookName} ${ch}${unit}은 ${last}절까지 있습니다 — ${ch}:${to}까지 표시합니다.`;
          }
        }
        for (const v of chVerses) if (v >= from && v <= to) targets.push({ chapter: ch, verse: v });
      }
    } else if (ref.verseStart === undefined) {
      targets = available.map((v) => ({ chapter: ref.chapter, verse: v }));
    } else {
      const lastVerse = available[available.length - 1];
      if (ref.verseStart > lastVerse) {
        return {
          ok: false,
          reason: `${ref.bookName} ${ref.chapter}${unit}은 ${lastVerse}절까지 있습니다.`,
        };
      }
      const end = Math.min(ref.verseEnd ?? ref.verseStart, lastVerse);
      if ((ref.verseEnd ?? ref.verseStart) > lastVerse) {
        notice = `${ref.bookName} ${ref.chapter}${unit}은 ${lastVerse}절까지 있습니다 — ${ref.verseStart}-${end}절로 표시합니다.`;
      }
      targets = available
        .filter((v) => v >= ref.verseStart! && v <= end)
        .map((v) => ({ chapter: ref.chapter, verse: v }));
    }

    if (targets.length === 0) {
      // 범위 안인데 노트가 하나도 없다(그 절 파일만 빠짐) — 0절을 조용히 보여 주지 않는다
      return {
        ok: false,
        reason: `${formatMissing(ref)} 구절 노트가 볼트에 없습니다 (동기화가 끝나지 않았거나 파일이 빠졌습니다).`,
      };
    }

    const bookFiles = this.ensureBookFiles(ref.abbrev);
    const verses = await Promise.all(
      targets.map(async ({ chapter, verse }): Promise<VerseData> => {
        const linkTarget = `${ref.abbrev}${chapter}_${verse}`;
        // 직계 경로 조합 대신 재귀 인덱스 조회 — 중첩·NFD 실파일도 TFile 참조로 읽는다
        const file = bookFiles?.byLink.get(linkTarget);
        if (!file) return { chapter, verse, linkTarget, texts: {} };
        let content: string;
        try {
          content = await this.app.vault.cachedRead(file);
        } catch {
          // 동기화 중 삭제된 스테일 참조 — 미존재 파일과 동일하게 처리
          return { chapter, verse, linkTarget, texts: {} };
        }
        const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
        const texts = extractVerseTexts(content);
        if (strip) {
          for (const key of Object.keys(texts) as Version[]) {
            texts[key] = stripAnnotations(texts[key]!);
          }
        }
        return {
          chapter,
          verse,
          linkTarget,
          path: file.path,
          texts,
          related: extractRefLinks(fm?.["관련구절"]),
          parallel: extractRefLinks(fm?.["평행본문"]),
        };
      }),
    );

    return { ok: true, result: { verses, notice } };
  }

  /** 주석 폴더(볼트 루트 기준) 아래 전체 md 파일에서 통합주석 인덱스를 lazy 구축 */
  private ensureCommentaryIndex(): Map<string, string> | null {
    if (this.commentaryIndex) return this.commentaryIndex;
    const root = this.commentaryRoot();
    if (!root) return null;
    const folder = this.app.vault.getAbstractFileByPath(root);
    if (!(folder instanceof TFolder)) return null;
    const files = markdownFilesIn(folder).map((f) => ({ path: f.path, name: f.name }));
    this.commentaryIndex = buildCommentaryIndex(files);
    return this.commentaryIndex;
  }

  /** 설정 탭의 주석 폴더 검증 버튼용 */
  async validateCommentary(): Promise<{ ok: boolean; messages: string[] }> {
    const root = this.commentaryRoot();
    if (!root) {
      return {
        ok: false,
        messages: [
          "주석 폴더가 설정되지 않았습니다. 비워두면 주석 바로가기 없이 다른 기능은 정상 작동합니다.",
        ],
      };
    }
    const folder = this.app.vault.getAbstractFileByPath(root);
    if (!(folder instanceof TFolder)) {
      return { ok: false, messages: [`주석 폴더를 찾을 수 없습니다: "${root}"`] };
    }
    this.commentaryIndex = null;
    const index = this.ensureCommentaryIndex()!;
    if (index.size === 0) {
      return {
        ok: false,
        messages: [
          `⚠️ 폴더는 있지만 "책이름 N장 통합주석.md" 형식의 노트를 찾지 못했습니다: "${root}"`,
        ],
      };
    }
    const bookCount = new Set([...index.keys()].map((k) => k.split("|")[0])).size;
    return { ok: true, messages: [`✅ 통합주석 노트 ${index.size}개 인식 (${bookCount}권)`] };
  }

  /**
   * 해당 절이 속한 장 통합주석 노트와 pericope 헤딩을 찾는다.
   * 주석 폴더 아래를 파일명("{책이름} {N}장 통합주석.md")으로 인덱싱하므로
   * 내부 폴더 구조(구약/신약 층, 책 폴더명)와 무관하게 동작한다.
   * 헤딩: "## 3:14-17 - 제목" 중 절이 범위에 포함되는 것.
   */
  findCommentary(
    abbrev: string,
    chapter: number,
    verse: number | null,
  ): { path: string; heading?: string; label: string } | null {
    const book = BOOK_BY_ABBREV.get(abbrev);
    if (!book) return null;
    const index = this.ensureCommentaryIndex();
    if (!index) return null;
    const path = index.get(`${book.name}|${chapter}`);
    if (!path) return null;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return null;

    const fallbackLabel = `${book.name} ${chapter}장 통합주석`;
    if (verse === null) return { path, label: fallbackLabel };

    const headings = this.app.metadataCache.getFileCache(file)?.headings ?? [];
    for (const h of headings) {
      if (h.level !== 2) continue;
      const m = h.heading.match(/^(\d+):(\d+)(?:-(\d+))?/);
      if (!m) continue;
      const ch = parseInt(m[1], 10);
      const from = parseInt(m[2], 10);
      const to = m[3] ? parseInt(m[3], 10) : from;
      if (ch === chapter && verse >= from && verse <= to) {
        return { path, heading: h.heading, label: h.heading };
      }
    }
    return { path, label: fallbackLabel };
  }

  /** 설정 탭의 설교 폴더 검증 버튼용 */
  async validateSermonFolder(): Promise<{ ok: boolean; messages: string[] }> {
    const root = normalizeFolderPath(this.getPaths().sermonFolder);
    if (!root) {
      return {
        ok: true,
        messages: [
          "설교 폴더가 비어 있습니다 — 성경·주석·연구 자료 폴더를 제외한 전체 볼트에서 인용을 찾습니다.",
        ],
      };
    }
    const folder = this.app.vault.getAbstractFileByPath(root);
    if (!(folder instanceof TFolder)) {
      return { ok: false, messages: [`설교 폴더를 찾을 수 없습니다: "${root}"`] };
    }
    const count = this.app.vault
      .getMarkdownFiles()
      .filter((f) => isUnderFolder(f.path, root)).length;
    return { ok: true, messages: [`✅ 설교 폴더 인식 — 노트 ${count}개`] };
  }

  /** 설정 탭의 연구 자료 폴더 검증 버튼용 — 노트 수와, 그중 구절 노트를 링크한 노트 수 */
  async validateResearchFolder(): Promise<{ ok: boolean; messages: string[] }> {
    const root = this.researchRoot();
    if (!root) {
      return {
        ok: true,
        messages: [
          "연구 자료 폴더가 비어 있습니다 — 모달에 연구 자료를 표시하지 않습니다. 다른 기능은 그대로 작동합니다.",
        ],
      };
    }
    const folder = this.researchFolder();
    if (!folder) {
      return { ok: false, messages: [`연구 자료 폴더를 찾을 수 없습니다: "${root}"`] };
    }
    const bibleRoots = [this.otPath(), this.ntPath()].filter(Boolean);
    const excludes = [...bibleRoots, this.commentaryRoot()].filter(Boolean);
    if (excludes.some((p) => isUnderFolder(folder.path, p))) {
      return {
        ok: false,
        messages: [
          "⚠️ 연구 자료 폴더가 성경 폴더나 주석 폴더 안에 있습니다. 그 안의 노트는 연구 자료로 보여 주지 않으니, 연구 노트를 따로 모아 둔 폴더를 선택해주세요.",
        ],
      };
    }
    const files = markdownFilesIn(folder).filter(
      (f) => !excludes.some((p) => isUnderFolder(f.path, p)),
    );
    if (files.length === 0) {
      return { ok: false, messages: [`⚠️ 폴더는 있지만 노트가 하나도 없습니다: "${folder.path}"`] };
    }
    const messages = [`✅ 연구 자료 폴더 인식 — 노트 ${files.length}개`];
    if (bibleRoots.length === 0) {
      messages.push(
        "ℹ️ 성경 폴더를 설정하면 구절 노트로 가는 링크가 있는 노트 수도 함께 확인합니다.",
      );
      return { ok: true, messages };
    }
    const links = this.app.metadataCache.resolvedLinks;
    const verses = new Set<string>();
    let linked = 0;
    for (const f of files) {
      let hit = false;
      for (const target in links[f.path] ?? {}) {
        if (!bibleRoots.some((p) => isUnderFolder(target, p))) continue;
        if (!VERSE_FILE_RE.test(nfc(target.split("/").pop() ?? ""))) continue;
        verses.add(target);
        hit = true;
      }
      if (hit) linked++;
    }
    if (linked === 0) {
      messages.push(
        "⚠️ 이 폴더의 노트에서 성경 구절 노트로 가는 링크를 찾지 못했습니다. 노트 안에 [[마6_13]]처럼 구절 노트 링크가 있어야 모달의 「연구 자료」에 나타납니다.",
      );
      return { ok: false, messages };
    }
    messages.push(
      `✅ 구절 노트를 링크한 노트 ${linked}개 · 링크된 구절 ${verses.size.toLocaleString("ko-KR")}개`,
    );
    return { ok: true, messages };
  }

  /**
   * 연구 자료 — 연구 자료 폴더 안에서 주어진 구절 노트들을 링크한 노트를, 위 노트(견해 지도 등) 아래에
   * 그 노트가 링크한 하위 폴더 노트(원문 발췌 등)를 묶어 돌려준다(research.ts). 캐시 없이 검색마다
   * 이 폴더만 훑는다 — 연구 노트 수만큼만 돌고, 새로 만든 노트도 링크 캐시가 갱신되는 즉시 잡힌다.
   */
  researchNotes(versePaths: string[]): ResearchItem[] {
    const targets = versePaths.filter(Boolean);
    if (targets.length === 0) return [];
    const folder = this.researchFolder();
    if (!folder) return [];
    // 성경·주석 폴더가 연구 자료 폴더 안에 있어도 구절 노트·주석 노트는 연구 자료가 아니다
    const excludes = [this.otPath(), this.ntPath(), this.commentaryRoot()].filter(Boolean);
    const links = this.app.metadataCache.resolvedLinks;
    const sources: ResearchSource[] = [];
    for (const file of markdownFilesIn(folder)) {
      if (excludes.some((p) => isUnderFolder(file.path, p))) continue;
      sources.push({ path: file.path, links: links[file.path] });
    }
    // 폴더 경로는 설정 문자열이 아니라 볼트가 돌려준 실제 경로로 — 정규화(NFC·NFD) 차이 방어
    return collectResearch(sources, folder.path, targets);
  }

  /**
   * 주어진 구절 노트들을 인용(링크)한 노트 경로 목록.
   * 설교 폴더가 있으면 그 안에서만, 없으면 성경·주석·연구 자료 폴더 제외 전체에서 찾는다.
   * 날짜 접두 파일명이 최신순이 되도록 경로 내림차순 정렬.
   */
  citingNotes(versePaths: string[]): string[] {
    const targets = versePaths.filter(Boolean);
    if (targets.length === 0) return [];
    // 주석 노트는 구절을 대량 링크하므로, 연구 노트는 「연구 자료」에 따로 나오므로 "인용한 설교"에서 제외
    const excludes = [
      this.otPath(),
      this.ntPath(),
      this.commentaryRoot(),
      this.researchRootPath(),
    ].filter(Boolean);
    const sermonRoot = normalizeFolderPath(this.getPaths().sermonFolder);
    const links = this.app.metadataCache.resolvedLinks;
    const results: string[] = [];
    for (const source in links) {
      if (excludes.some((p) => isUnderFolder(source, p))) continue;
      if (sermonRoot && !isUnderFolder(source, sermonRoot)) continue;
      const linkedTargets = links[source];
      for (const p of targets) {
        if (linkedTargets[p]) {
          results.push(source);
          break;
        }
      }
    }
    return results.sort().reverse();
  }

  /**
   * 설교 성경 지도 입력 — 설교 폴더 아래 노트마다 폴더 부서·속성 날짜·절 링크(속성 순서 / 전체).
   * 「인용한 설교」(citingNotes)와 같은 제외 규칙(성경·주석·연구 자료 폴더)과 같은 부서·날짜 판독.
   * 설교 폴더를 비우면 볼트 전체가 설교로 잡혀 지도가 무의미하므로 그리지 않는다(state "unset").
   * 노트를 열지 않고 메타데이터 캐시만 읽는다. 경로 비교는 NFC로 맞춘다(자모 분리 폴더 방어).
   */
  sermonAtlasInput(dateKeys: readonly string[] = ["date", "설교일"]): {
    state: "unset" | "missing" | "ok";
    root: string;
    notes: AtlasInputNote[];
  } {
    const root = normalizeFolderPath(this.getPaths().sermonFolder);
    if (!root) return { state: "unset", root, notes: [] };
    const folder = this.app.vault.getAbstractFileByPath(root);
    if (!(folder instanceof TFolder)) return { state: "missing", root, notes: [] };

    const verseRoots = [this.otPath(), this.ntPath()].filter(Boolean).map(nfc);
    const excludes = [...verseRoots, nfc(this.commentaryRoot()), nfc(this.researchRootPath())].filter(
      Boolean,
    );
    const isVerse = (p: string) => {
      const q = nfc(p);
      return verseRoots.some((r) => isUnderFolder(q, r));
    };
    const base = nfc(root);
    const cache = this.app.metadataCache;
    const notes: AtlasInputNote[] = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      const path = nfc(file.path);
      if (!isUnderFolder(path, base)) continue;
      if (excludes.some((p) => isUnderFolder(path, p))) continue;
      const meta = cache.getFileCache(file);
      const propertyVerses: string[] = [];
      for (const l of meta?.frontmatterLinks ?? []) {
        const dest = cache.getFirstLinkpathDest(getLinkpath(l.link), file.path);
        if (dest && isVerse(dest.path)) propertyVerses.push(dest.basename);
      }
      const linkedVerses = Object.keys(cache.resolvedLinks[file.path] ?? {})
        .filter(isVerse)
        .map((p) => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/, ""));
      let propertyDate: SermonDate | undefined;
      for (const key of dateKeys) {
        propertyDate = dateFromProperty(meta?.frontmatter?.[key]);
        if (propertyDate) break;
      }
      notes.push({
        path: file.path,
        basename: file.basename,
        group: sermonGroup(path, base),
        propertyVerses,
        linkedVerses,
        propertyDate,
      });
    }
    return { state: "ok", root: folder.path, notes };
  }

  /**
   * 이 노트가 링크한 절 노트 중 한 책(약자)의 것 — 설교 성경 지도 미리보기에서 그 책 인용 위치를 강조할 때.
   * resolvedLinks라 속성 링크도 들어 있다(본문에 없으면 미리보기 배지가 「속성에서만 인용」). 캐시만 읽는다.
   */
  versePathsLinkedFrom(notePath: string, abbrev: string): string[] {
    const verseRoots = [this.otPath(), this.ntPath()].filter(Boolean).map(nfc);
    if (verseRoots.length === 0) return [];
    const out: string[] = [];
    for (const dest of Object.keys(this.app.metadataCache.resolvedLinks[notePath] ?? {})) {
      const q = nfc(dest);
      if (!verseRoots.some((r) => isUnderFolder(q, r))) continue;
      const name = q.slice(q.lastIndexOf("/") + 1).replace(/\.md$/, "");
      if (verseFromName(name)?.book === abbrev) out.push(dest);
    }
    return out;
  }
}
