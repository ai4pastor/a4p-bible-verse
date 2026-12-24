import { Plugin, TFolder } from "obsidian";
import { AtlasViewState, SermonAtlasModal, defaultAtlasState } from "./atlas-modal";
import { BibleData } from "./bible-data";
import { sanitizeFontScale } from "./font-scale";
import { sanitizeModalSize } from "./modal-size";
import { isUnderFolder, normalizeFolderPath } from "./paths";
import { RecentSearch, addRecent, sanitizeRecents } from "./recent";
import { SETTINGS_VERSION, migrateSettings } from "./settings-migrate";
import { ResumePoint, VerseInsertModal } from "./modal";
import { BibleVerseSuggest } from "./suggest";
import { VerseIndex } from "./verse-index";
import { VersionFixes, sanitizeVersionSettings, versionNames } from "./versions";
import {
  BibleVerseSettings,
  BibleVerseSettingTab,
  DEFAULT_SETTINGS,
} from "./settings";

/** 최근 찾은 구절을 담는 볼트별 저장소 열쇠 */
const RECENT_STORE_KEY = "a4p-bible-verse-recent";

interface PersistedState {
  /** 설정 스키마 버전 — v0.7 이하 파일에는 없음(= v1) */
  settingsVersion?: number;
  settings: BibleVerseSettings;
}

export default class BibleVersePlugin extends Plugin {
  settings!: BibleVerseSettings;
  bibleData!: BibleData;
  verseIndex!: VerseIndex;
  /** 설교 성경 지도 창에서 보던 화면 — 다시 열면 그대로(옵시디언을 끄면 초기화, 저장하지 않음) */
  atlasState: AtlasViewState = defaultAtlasState();
  /**
   * 성경 구절 창을 닫을 때 보던 미리보기 — 다시 열면 빈 화면의 「이어 보기」로 돌아갈 수 있다
   * (옵시디언을 끄면 초기화, 저장하지 않음)
   */
  resumePoint: ResumePoint | null = null;
  /** 최근 찾은 구절·단어 — 처음 창을 열 때 이 기기의 저장소에서 읽는다(부팅 비용 0) */
  private recentCache: RecentSearch[] | null = null;
  private loadedSettingsVersion = SETTINGS_VERSION;
  /** onLayoutReady 콜백이 플러그인 unload 이후 실행되는 경우를 막는 플래그 */
  private unloaded = false;

  async onload() {
    await this.loadState();
    this.bibleData = new BibleData(this.app, () => ({
      otPath: this.settings.otPath,
      ntPath: this.settings.ntPath,
      commentaryPath: this.settings.commentaryPath,
      researchPath: this.settings.researchPath,
      sermonFolder: this.settings.sermonFolder,
      versionNames: versionNames(this.settings.versions),
    }));
    this.verseIndex = new VerseIndex(
      this.app,
      this.bibleData,
      () => [this.settings.otPath, this.settings.ntPath],
      `${this.manifest.dir ?? ".obsidian/plugins/a4p-bible-verse"}/verse-index.json`,
    );
    this.addSettingTab(new BibleVerseSettingTab(this.app, this));

    this.addCommand({
      id: "insert-bible-verse",
      name: "성경 구절 검색·삽입",
      // editorCallback을 쓰면 편집기가 없을 때 팔레트에서 커맨드가 사라진다 —
      // 항상 노출하고, 편집기가 없으면 복사 전용 모드로 연다
      callback: () => {
        const editor = this.app.workspace.activeEditor?.editor ?? null;
        new VerseInsertModal(this.app, this, editor).open();
      },
    });

    // 설교 성경 지도 (v0.15) — 성경 구절 모달처럼 큰 창으로. 계산은 창을 열 때만 한다
    this.addCommand({
      id: "open-sermon-atlas",
      name: "설교 성경 지도 열기",
      callback: () => new SermonAtlasModal(this.app, this).open(),
    });

    this.registerEditorSuggest(new BibleVerseSuggest(this));

    this.registerHoverLinkSource("a4p-bible-verse", {
      display: "A4P 성경구절",
      defaultMod: true,
    });

    // 부팅 비용 0 원칙 — onload는 등록만 한다.
    // vault 리스너는 볼트 트리가 완성된 뒤에만 등록한다. 그 전에 등록하면 옵시디언이 볼트
    // 최초 로드 때 기존 파일마다 create를 발생시켜(API 문서 명시) 부팅마다 파일 수만큼
    // (구절 노트 3만 개) 콜백이 돈다. 마이그레이션도 같은 시점(폴더 존재 판정에 트리 필요).
    this.app.workspace.onLayoutReady(() => {
      if (this.unloaded) return; // 레이아웃 준비 전에 플러그인이 꺼졌으면 리스너를 남기지 않는다
      this.registerVaultListeners();
      void this.migrateIfNeeded();
    });
  }

  onunload() {
    this.unloaded = true;
  }


  // ── 최근 찾은 구절 (이 기기의 볼트별 저장소 — data.json에 넣지 않아 동기화·설정 호환과 무관) ──

  /** 옵시디언 1.8.7부터 있는 볼트별 저장소 — 그 전 판에서는 창이 열려 있는 동안만 기억한다 */
  private get localStore(): {
    load: (key: string) => unknown;
    save: (key: string, data: unknown) => void;
  } | null {
    const app = this.app as unknown as {
      loadLocalStorage?: (key: string) => unknown;
      saveLocalStorage?: (key: string, data: unknown) => void;
    };
    if (typeof app.loadLocalStorage !== "function" || typeof app.saveLocalStorage !== "function") {
      return null;
    }
    return {
      load: (key) => app.loadLocalStorage!(key),
      save: (key, data) => app.saveLocalStorage!(key, data),
    };
  }

  recentSearches(): RecentSearch[] {
    if (!this.recentCache) {
      let raw: unknown = null;
      try {
        raw = this.localStore?.load(RECENT_STORE_KEY) ?? null;
      } catch (e) {
        console.error("[a4p-bible-verse] 최근 검색을 읽지 못했습니다:", e);
      }
      this.recentCache = sanitizeRecents(raw);
    }
    return this.recentCache;
  }

  rememberSearch(item: RecentSearch) {
    this.saveRecents(addRecent(this.recentSearches(), item));
  }

  clearRecentSearches() {
    this.saveRecents([]);
    this.resumePoint = null;
  }

  private saveRecents(list: RecentSearch[]) {
    this.recentCache = list;
    try {
      this.localStore?.save(RECENT_STORE_KEY, list.length > 0 ? list : null);
    } catch (e) {
      console.error("[a4p-bible-verse] 최근 검색을 저장하지 못했습니다:", e);
    }
  }

  /**
   * 구절 노트 변경 시 인덱스 증분 갱신(빌드 전에는 no-op) + 책 단위 캐시 무효화,
   * 주석 폴더 내 파일 변동 시 주석 인덱스 무효화. onLayoutReady 이후에만 호출된다.
   */
  private registerVaultListeners() {
    this.registerEvent(
      this.app.vault.on("modify", (f) => this.verseIndex.handleFileEvent(f, "modify")),
    );
    // 순서: 절 파일 캐시(bibleData)를 먼저 비운 뒤 본문 인덱스 — 인덱스가 「이 파일이 그 절의 노트인가」를
    // 새로 만든 절 파일 목록에 물어본다
    this.registerEvent(
      this.app.vault.on("create", (f) => {
        this.bibleData.handleVaultChange(f.path, f instanceof TFolder);
        this.verseIndex.handleFileEvent(f, "create");
        this.touchCommentary(f.path);
      }),
    );
    this.registerEvent(
      this.app.vault.on("delete", (f) => {
        this.bibleData.handleVaultChange(f.path, f instanceof TFolder);
        this.verseIndex.handleFileEvent(f, "delete");
        this.touchCommentary(f.path);
      }),
    );
    this.registerEvent(
      this.app.vault.on("rename", (f, oldPath) => {
        const isFolder = f instanceof TFolder;
        this.bibleData.handleVaultChange(f.path, isFolder);
        this.bibleData.handleVaultChange(oldPath, isFolder);
        this.verseIndex.handleFileEvent(f, "rename", oldPath);
        this.touchCommentary(f.path);
        this.touchCommentary(oldPath);
      }),
    );
  }

  /** 주석 폴더 하위 파일 변동이면 주석 인덱스 무효화 */
  private touchCommentary(path: string) {
    const root = normalizeFolderPath(this.settings.commentaryPath);
    if (root && isUnderFolder(path, root)) this.bibleData.invalidateCommentary();
  }

  async loadState() {
    const raw = ((await this.loadData()) ?? {}) as Partial<PersistedState>;
    // 역본 불변식 보정 — 순수 함수라 I/O 없음(부팅 비용 0). 배열을 새로 만들어 DEFAULT_SETTINGS와의
    // 공유(얕은 스프레드 → 제자리 수정이 기본값을 오염시키던 문제)도 끊는다.
    this.settings = sanitizeVersionSettings({
      ...DEFAULT_SETTINGS,
      ...(raw.settings ?? {}),
    }).settings;
    // 창 크기 — 손으로 고친 data.json의 이상한 값도 기본으로 되돌린다
    const size = sanitizeModalSize(this.settings.modalWidth, this.settings.modalHeight);
    this.settings.modalWidth = size.width;
    this.settings.modalHeight = size.height;
    this.settings.fontScale = sanitizeFontScale(this.settings.fontScale);
    // 저장된 설정이 없으면(신규 설치) 마이그레이션 불필요 — 최신 버전으로 간주
    this.loadedSettingsVersion = raw.settings ? (raw.settingsVersion ?? 1) : SETTINGS_VERSION;
  }

  private async migrateIfNeeded() {
    if (this.loadedSettingsVersion >= SETTINGS_VERSION) return;
    const { settings, changed } = migrateSettings(this.settings, this.loadedSettingsVersion, {
      folderExists: (p) =>
        this.app.vault.getAbstractFileByPath(normalizeFolderPath(p)) instanceof TFolder,
    });
    this.settings = settings;
    this.loadedSettingsVersion = SETTINGS_VERSION;
    if (changed) {
      this.bibleData.invalidate();
      this.verseIndex.invalidate();
    }
    await this.persist();
  }

  /**
   * 역본 목록·기본 역본·병렬 쌍을 바꾸는 유일한 경로 — 불변식 보정 후 저장한다.
   * 목록은 UI 어휘일 뿐(파서는 모든 콜아웃을 읽음)이라 본문 인덱스는 무효화하지 않는다.
   * 반환값은 보정된 항목 — 설정 탭이 "기본 역본을 X로 바꿨습니다" 안내에 쓴다.
   */
  async updateVersionSettings(
    patch: Partial<Pick<BibleVerseSettings, "versions" | "defaultVersion" | "parallelVersions">>,
  ): Promise<VersionFixes> {
    const { settings, fixes } = sanitizeVersionSettings({ ...this.settings, ...patch });
    this.settings = settings;
    await this.persist();
    return fixes;
  }

  async persist() {
    const payload: PersistedState = {
      settingsVersion: SETTINGS_VERSION,
      settings: this.settings,
    };
    await this.saveData(payload);
  }
}
