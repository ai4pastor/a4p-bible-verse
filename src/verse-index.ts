import { App, Platform, TAbstractFile, TFile } from "obsidian";
import { BibleData } from "./bible-data";
import { BOOK_BY_ABBREV, BookInfo } from "./books";
import { REFRESH_CONFIRM_LIMIT, planIndexRefresh } from "./index-refresh";
import { extractVerseTexts } from "./note-parser";
import { isUnderFolder, normalizeFolderPath } from "./paths";
import { normalizeText } from "./search";
import { IndexEntry, Version } from "./types";
import { VERSE_FILE_RE, nfc } from "./verse-files";

/**
 * 본문 키워드 검색용 전체 구절 인덱스.
 *
 * - lazy 빌드: 첫 키워드 검색 시 ensureBuilt() 호출 (참조 검색에는 비용 0)
 * - 디스크 캐시: {플러그인 폴더}/verse-index.json — 재시작 후에도 전체 읽기 없이 ~1초 내 로드.
 *   노트마다 수정 시각을 견주어 **바뀐 절만 다시 읽는다**(index-refresh.ts). 예전에는 구절 노트가
 *   하나만 바뀌어도 캐시 전체를 버려, 켤 때마다 「인덱스를 만들까요?」가 떴다
 * - 세션 내 증분 갱신: vault 파일 이벤트로 해당 절만 재파싱
 */

// v2: biblePath가 정규화된 경로로 기록되고 책 폴더 재귀 탐색으로 인식 집합이 달라질 수 있음
// (구약/신약 분리 후에는 biblePath에 두 루트를 "\n"으로 이어 기록 — 값이 달라지면 자동 재빌드)
// v3: 파서가 제목 무관 — 본문 섹션의 모든 [!quote] 콜아웃을 제목 그대로 담고, 콜아웃 경계 수정.
// 역본 목록은 UI 어휘라 캐시 키에 넣지 않는다 (목록을 바꿔도 재빌드 없음).
// 0.16.1: 항목마다 mtime을 더했지만 버전은 그대로 — 옛 캐시는 maxMtime을 기준으로 이어 쓰고(다시 만들지 않음),
// 옛 판 플러그인이 새 캐시를 읽어도 덤으로 든 필드는 무시한다.
const SCHEMA_VERSION = 3;
/** 캐시를 이어 쓴 뒤 다시 저장하기까지 기다리는 시간 — 첫 검색 결과가 뜬 다음에 쓴다(30MB 쓰기) */
const SAVE_DELAY_MS = 3000;
/** 파일 이벤트를 모아 한 번에 반영하는 간격 */
const EVENT_BATCH_MS = 250;
/** 청크 크기 — 청크마다 이벤트 루프에 양보해 UI 프리즈를 막는다 */
const CHUNK_SIZE = 200;

/** 사용자가 전체 생성 확인창에서 취소했을 때 ensureBuilt가 돌려주는 안내 (에러가 아님) */
export const BUILD_CANCELLED =
  "본문 인덱스 생성을 취소했습니다 — 장절 참조로 검색하거나, 다시 단어를 입력하면 다시 물어봅니다.";

interface CacheMeta {
  schemaVersion: number;
  biblePath: string;
  fileCount: number;
  maxMtime: number;
}

interface CacheFile extends CacheMeta {
  entries: IndexEntry[];
}

export type IndexStatus = "idle" | "building" | "ready";
type FileEventKind = "modify" | "create" | "delete" | "rename";

const yieldToUI = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** 전역 정경 순 정렬 키 (구약 1-39, 신약 40-66) */
function makeSortKey(book: BookInfo, chapter: number, verse: number): number {
  const globalOrder = book.testament === "신약" ? book.order + 39 : book.order;
  return globalOrder * 1_000_000 + chapter * 1_000 + verse;
}

export class VerseIndex {
  private _entries: IndexEntry[] = [];
  private _status: IndexStatus = "idle";
  private buildPromise: Promise<string | null> | null = null;
  /** 설정이 바뀌어 인덱스를 비울 때마다 올린다 — 만드는 도중에 바뀌면 그 결과는 버리고 다시 만든다 */
  private generation = 0;
  /** 만드는 동안 들어온 파일 이벤트 — 다 만든 뒤에 차례로 반영한다(그새 고친 절을 놓치지 않게) */
  private queued: Array<{ file: TAbstractFile; kind: FileEventKind; oldPath?: string }> = [];
  /** 경로 → 항목 (파일 이벤트를 전체 훑지 않고 반영) — 인덱스를 바꿔 끼우면 다시 만든다 */
  private byPath: Map<string, IndexEntry> | null = null;
  /** 고치거나 새로 생긴 구절 노트 — 잠깐 모았다가 한 번에 읽는다(동기화로 수천 개가 몰려와도 책마다 한 번만 확인) */
  private pending = new Map<string, TFile>();
  private flushTimer: number | null = null;

  constructor(
    private app: App,
    private data: BibleData,
    private getBiblePaths: () => string[],
    private cacheFilePath: string,
  ) {}

  /** 정규화된 성경 루트 경로들 (구약·신약, 빈 값 제외) */
  private basePaths(): string[] {
    return this.getBiblePaths().map(normalizeFolderPath).filter(Boolean);
  }

  get status(): IndexStatus {
    return this._status;
  }

  /** ready 전에는 빈 배열 */
  get entries(): IndexEntry[] {
    return this._status === "ready" ? this._entries : [];
  }

  /** 설정(성경 폴더 경로) 변경 시 호출 — 다음 검색 때 다시 빌드된다 */
  invalidate() {
    this.generation++;
    this._entries = [];
    this.byPath = null;
    this.queued = [];
    this.pending.clear();
    this._status = "idle";
  }

  /**
   * 인덱스를 준비시킨다 (디스크 캐시를 이어 쓰거나 전체 빌드).
   * 성공 시 null, 실패·취소 시 사용자 안내 문구(한국어)를 반환한다 (취소는 BUILD_CANCELLED).
   * confirmFullBuild가 있으면 많이 읽어야 할 때만(캐시가 없거나 바뀐 노트가 REFRESH_CONFIRM_LIMIT를
   * 넘을 때) 읽을 노트 수를 넘겨 승인을 받는다 — 바뀐 노트 몇 개를 다시 읽는 일은 묻지 않는다.
   * 동시 호출은 진행 중인 빌드를 공유한다 (single-flight).
   */
  ensureBuilt(
    onProgress?: (done: number, total: number) => void,
    confirmFullBuild?: (fileCount: number) => Promise<boolean>,
  ): Promise<string | null> {
    if (this._status === "ready") return Promise.resolve(null);
    if (this.buildPromise) return this.buildPromise;
    if (Platform.isMobile) {
      return Promise.resolve(
        "모바일에서는 본문 키워드 검색을 지원하지 않습니다 (장절 참조 검색은 가능).",
      );
    }
    this._status = "building";
    this.buildPromise = this.doBuild(onProgress, confirmFullBuild)
      .catch((e) => {
        console.error("[a4p-bible-verse] 인덱스 빌드 실패", e);
        return "본문 인덱스 생성에 실패했습니다. 콘솔 로그를 확인해주세요.";
      })
      .then((result) => {
        if (result !== null) this._status = "idle"; // 실패 → 다음 검색에서 재시도
        return result;
      })
      .finally(() => {
        this.buildPromise = null;
      });
    return this.buildPromise;
  }

  private async doBuild(
    onProgress?: (done: number, total: number) => void,
    confirmFullBuild?: (fileCount: number) => Promise<boolean>,
  ): Promise<string | null> {
    const generation = this.generation;
    const enumerated = this.data.enumerateVerseFiles();
    if (!enumerated.ok) return enumerated.reason;
    const { files } = enumerated;

    const meta: CacheMeta = {
      schemaVersion: SCHEMA_VERSION,
      biblePath: this.basePaths().join("\n"),
      fileCount: files.length,
      maxMtime: files.reduce((max, f) => Math.max(max, f.file.stat.mtime), 0),
    };

    // 저장해 둔 인덱스가 있으면 그대로인 절은 그것을 쓰고, 바뀌었거나 새로 생긴 절만 읽는다
    const cached = await this.readCache(meta);
    const plan = cached
      ? planIndexRefresh(
          files.map((f) => ({ path: f.file.path, mtime: f.file.stat.mtime })),
          cached.entries,
          cached.maxMtime,
        )
      : null;
    const toRead = plan ? plan.toRead : files.map((_, i) => i);

    // 많이 읽어야 할 때만 사용자 승인 (저사양 PC·동기화 중 볼트 보호) — 캐시가 없거나,
    // 패키지를 새로 깔아 대부분이 바뀐 경우. 노트 몇 개가 바뀐 것은 묻지 않고 조용히 다시 읽는다
    const heavy = !plan || toRead.length > REFRESH_CONFIRM_LIMIT;
    if (heavy && confirmFullBuild && !(await confirmFullBuild(toRead.length))) {
      return BUILD_CANCELLED;
    }

    const entries: Array<IndexEntry | null> = plan ? plan.kept : files.map(() => null);
    let unreadable = 0;
    for (let i = 0; i < toRead.length; i += CHUNK_SIZE) {
      const chunk = toRead.slice(i, i + CHUNK_SIZE);
      await Promise.all(
        chunk.map(async (at) => {
          const { file, book, chapter, verse } = files[at];
          const mtime = file.stat.mtime; // 읽기 전에 적는다 — 읽는 사이 바뀌면 다음에 다시 읽게
          try {
            const content = await this.app.vault.cachedRead(file);
            entries[at] = this.toEntry(book, chapter, verse, file.path, content, mtime);
          } catch (e) {
            // 노트 하나를 못 읽었다(동기화 중 사라짐 등) — 그 절만 빼고 계속한다. 전체를 실패시키지 않는다
            unreadable++;
            entries[at] = null;
            if (unreadable <= 3) console.warn("[a4p-bible-verse] 구절 노트를 읽지 못해 건너뜀:", file.path, e);
          }
        }),
      );
      // 만드는 도중에 성경 폴더 설정이 바뀌었다 — 옛 폴더의 결과를 쓰지 않고 새 설정으로 다시 만든다
      if (generation !== this.generation) return this.doBuild(onProgress, confirmFullBuild);
      // 바뀐 노트 몇 개를 읽는 동안에는 진행률을 띄우지 않는다 (금방 끝난다)
      if (heavy) onProgress?.(Math.min(i + CHUNK_SIZE, toRead.length), toRead.length);
      await yieldToUI();
    }

    if (generation !== this.generation) return this.doBuild(onProgress, confirmFullBuild);
    this._entries = entries.filter((e): e is IndexEntry => e !== null);
    this.byPath = null;
    this._status = "ready";
    // 만드는 동안 들어온 파일 이벤트를 이제 반영한다
    const queued = this.queued;
    this.queued = [];
    for (const ev of queued) this.handleFileEvent(ev.file, ev.kind, ev.oldPath);
    // 달라진 것이 있을 때만 다시 저장 — 비동기로, 첫 검색 응답을 캐시 쓰기(수십 MB)로 지연시키지 않는다
    // (못 읽은 노트가 있으면 저장하지 않는다 — 다음에 켤 때 그 절을 다시 읽어 보게)
    const changed = !plan || toRead.length > 0 || plan.removed > 0 || plan.upgraded > 0;
    if (changed && unreadable === 0) this.scheduleSave(meta);
    return null;
  }

  private toEntry(
    book: BookInfo,
    chapter: number,
    verse: number,
    path: string,
    content: string,
    mtime: number,
  ): IndexEntry {
    const texts = extractVerseTexts(content);
    for (const key of Object.keys(texts) as Version[]) {
      texts[key] = normalizeText(texts[key]!);
    }
    return {
      abbrev: book.abbrev,
      bookName: book.name,
      sortKey: makeSortKey(book, chapter, verse),
      chapter,
      verse,
      linkTarget: `${book.abbrev}${chapter}_${verse}`,
      path,
      texts,
      mtime,
    };
  }

  // ── 디스크 캐시 ────────────────────────────────────────

  /**
   * 저장해 둔 인덱스를 읽는다 — 같은 성경 폴더 · 같은 형식일 때만 쓴다(없거나 다르면 null = 전체 빌드).
   * 파일 수·수정 시각이 달라도 버리지 않는다 — 무엇을 다시 읽을지는 planIndexRefresh가 정한다.
   */
  private async readCache(meta: CacheMeta): Promise<{ entries: IndexEntry[]; maxMtime: number } | null> {
    try {
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(this.cacheFilePath))) return null;
      const raw = JSON.parse(await adapter.read(this.cacheFilePath)) as Partial<CacheFile>;
      if (
        raw.schemaVersion !== meta.schemaVersion ||
        raw.biblePath !== meta.biblePath ||
        !Array.isArray(raw.entries)
      ) {
        return null;
      }
      return {
        entries: raw.entries as IndexEntry[],
        maxMtime: typeof raw.maxMtime === "number" ? raw.maxMtime : 0,
      };
    } catch (e) {
      console.warn("[a4p-bible-verse] 인덱스 캐시 로드 실패 — 다시 생성합니다", e);
      return null;
    }
  }

  /** 잠시 뒤 지금 인덱스를 저장한다 — 그새 설정이 바뀌어 인덱스를 비웠으면 쓰지 않는다 */
  private scheduleSave(meta: CacheMeta) {
    window.setTimeout(() => {
      if (this._status !== "ready") return;
      if (meta.biblePath !== this.basePaths().join("\n")) return;
      void this.saveCache(meta, this._entries);
    }, SAVE_DELAY_MS);
  }

  private async saveCache(meta: CacheMeta, entries: IndexEntry[]): Promise<void> {
    try {
      const payload: CacheFile = { ...meta, entries };
      await this.app.vault.adapter.write(this.cacheFilePath, JSON.stringify(payload));
    } catch (e) {
      console.warn("[a4p-bible-verse] 인덱스 캐시 저장 실패 (기능에는 영향 없음)", e);
    }
  }

  // ── 세션 내 증분 갱신 ──────────────────────────────────

  /** vault 파일 이벤트 처리 — 만드는 중이면 모아 두었다가 다 만든 뒤에 반영한다 */
  handleFileEvent(file: TAbstractFile, kind: FileEventKind, oldPath?: string): void {
    if (this._status === "building") {
      // 구절 노트의 이벤트만 모은다 (볼트의 다른 노트 저장까지 쌓지 않게)
      if (this.parseVersePath(file.path) || (oldPath && this.parseVersePath(oldPath))) {
        this.queued.push({ file, kind, oldPath });
      }
      return;
    }
    if (this._status !== "ready") return;
    if (kind === "rename" && oldPath) {
      this.pending.delete(oldPath);
      this.removeByPath(oldPath);
    }
    if (kind === "delete") {
      this.pending.delete(file.path);
      this.removeByPath(file.path);
      return;
    }
    if (!(file instanceof TFile) || !this.parseVersePath(file.path)) return;
    this.pending.set(file.path, file);
    if (this.flushTimer === null) {
      this.flushTimer = window.setTimeout(() => {
        this.flushTimer = null;
        const files = Array.from(this.pending.values());
        this.pending.clear();
        for (const f of files) void this.addOrUpdate(f);
      }, EVENT_BATCH_MS);
    }
  }

  /** 경로가 성경 폴더 하위의 구절 노트인지 판별 */
  private parseVersePath(
    path: string,
  ): { book: BookInfo; chapter: number; verse: number } | null {
    const name = nfc(path.split("/").pop() ?? "");
    const m = name.match(VERSE_FILE_RE);
    if (!m) return null; // 대부분의 이벤트(다른 노트 저장)는 여기서 끝난다
    const book = BOOK_BY_ABBREV.get(m[1]);
    if (!book) return null;
    const bases = this.basePaths();
    if (bases.length === 0 || !bases.some((b) => isUnderFolder(nfc(path), nfc(b)))) return null;
    return { book, chapter: parseInt(m[2], 10), verse: parseInt(m[3], 10) };
  }

  /** 경로 → 항목 지도 — 처음 쓸 때 한 번 만든다 */
  private pathMap(): Map<string, IndexEntry> {
    if (!this.byPath) this.byPath = new Map(this._entries.map((e) => [e.path, e]));
    return this.byPath;
  }

  /** 정경 순으로 정렬된 _entries에서 sortKey가 key 이상인 첫 자리 (이분 탐색) */
  private lowerBound(key: number): number {
    let lo = 0;
    let hi = this._entries.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this._entries[mid].sortKey < key) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** 항목의 자리 — 같은 sortKey가 여럿일 수 있어(옛 중복) 그 구간에서 같은 객체를 찾는다 */
  private indexOfEntry(entry: IndexEntry): number {
    for (let i = this.lowerBound(entry.sortKey); i < this._entries.length; i++) {
      if (this._entries[i] === entry) return i;
      if (this._entries[i].sortKey !== entry.sortKey) break;
    }
    return this._entries.indexOf(entry);
  }

  private removeByPath(path: string): void {
    if (!this.parseVersePath(path)) return;
    const map = this.pathMap();
    const entry = map.get(path);
    if (!entry) return;
    map.delete(path);
    const idx = this.indexOfEntry(entry);
    if (idx !== -1) this._entries.splice(idx, 1);
  }

  private async addOrUpdate(file: TFile): Promise<void> {
    const parsed = this.parseVersePath(file.path);
    if (!parsed) return;
    const linkTarget = `${parsed.book.abbrev}${parsed.chapter}_${parsed.verse}`;
    // 그 절의 노트로 쓰는 파일이 아니면 넣지 않는다 — 책 폴더 밖(보관 폴더)이나 더 깊은 곳의 중복 사본을
    // 고쳤을 때 같은 절이 두 줄, 세 줄로 늘던 문제
    if (this.data.verseFile(parsed.book.abbrev, linkTarget) !== file) return;
    const generation = this.generation;
    const mtime = file.stat.mtime;
    let content: string;
    try {
      content = await this.app.vault.cachedRead(file);
    } catch {
      return; // 읽는 사이 사라졌다 — 지우기 이벤트가 따로 온다
    }
    // 읽는 사이 인덱스를 비웠거나(설정 변경) 파일이 사라졌으면 넣지 않는다
    if (generation !== this.generation || this._status !== "ready") return;
    if (this.app.vault.getAbstractFileByPath(file.path) !== file) return;

    const entry = this.toEntry(parsed.book, parsed.chapter, parsed.verse, file.path, content, mtime);
    const map = this.pathMap();
    const existing = map.get(file.path);
    if (existing) {
      // 제자리에서 고친다 — 검색 결과가 들고 있는 항목도 함께 새 본문이 된다
      Object.assign(existing, entry);
      return;
    }
    // 같은 절의 다른 경로 항목(옮기기 전 자리 · 예전에 들어간 중복)은 걷어 낸다
    const at = this.lowerBound(entry.sortKey);
    while (this._entries[at]?.sortKey === entry.sortKey) {
      map.delete(this._entries[at].path);
      this._entries.splice(at, 1);
    }
    this._entries.splice(at, 0, entry);
    map.set(file.path, entry);
  }
}
