import { BOOK_BY_ABBREV, BOOK_TOKENS, BOOKS, BookInfo } from "./books";
import { BibleReference, ParseFailKind, ParseResult } from "./types";

/**
 * 책 이름(정식명 · 약자 · 별칭)만 친 입력이면 그 책 — 「마태복음」 · 「마」 · 「마태복음 」.
 * 장 · 절이 붙었거나 다른 글자가 섞였으면 null(장절 참조 · 단어 검색으로 간다).
 * 성경 구절 창이 이 입력에서 「그 책으로 한 설교」를 보여 준다.
 */
export function parseBookOnly(input: string): BookInfo | null {
  const query = input.normalize("NFC").trim().replace(/[\s.]+$/, "");
  if (!query) return null;
  return BOOK_TOKENS.find(([token]) => token === query)?.[1] ?? null;
}

/**
 * 입력에서만 받아 주는 느슨한 책 이름 — 「요한 3:16」 · 「마태 5:3」 · 「이사야서 53:5」 · 「John 3:16」.
 * 뒤에 장·절이 제대로 이어질 때만 책으로 읽는다: 「유다」 · 「요한」 · 「로마」는 성경 본문에 흔한 낱말이라
 * 숫자 없이 쓰면 단어 검색이어야 한다(그래서 books.ts의 별칭에 넣지 않고, parseBookOnly도 보지 않는다).
 */
const ENGLISH_NAMES: string[][] = [
  ["genesis", "gen"], ["exodus", "exod", "ex"], ["leviticus", "lev"], ["numbers", "num"],
  ["deuteronomy", "deut"], ["joshua", "josh"], ["judges", "judg"], ["ruth"],
  ["1samuel", "1sam"], ["2samuel", "2sam"], ["1kings", "1kgs"], ["2kings", "2kgs"],
  ["1chronicles", "1chr", "1chron"], ["2chronicles", "2chr", "2chron"], ["ezra"],
  ["nehemiah", "neh"], ["esther", "esth"], ["job"], ["psalms", "psalm", "ps"],
  ["proverbs", "prov"], ["ecclesiastes", "eccl", "eccles"], ["songofsongs", "songofsolomon", "song"],
  ["isaiah", "isa"], ["jeremiah", "jer"], ["lamentations", "lam"], ["ezekiel", "ezek"],
  ["daniel", "dan"], ["hosea", "hos"], ["joel"], ["amos"], ["obadiah", "obad"], ["jonah"],
  ["micah", "mic"], ["nahum", "nah"], ["habakkuk", "hab"], ["zephaniah", "zeph"],
  ["haggai", "hag"], ["zechariah", "zech"], ["malachi", "mal"],
  ["matthew", "matt", "mt"], ["mark", "mk"], ["luke", "lk"], ["john", "jn"], ["acts"],
  ["romans", "rom"], ["1corinthians", "1cor"], ["2corinthians", "2cor"], ["galatians", "gal"],
  ["ephesians", "eph"], ["philippians", "phil"], ["colossians", "col"],
  ["1thessalonians", "1thess"], ["2thessalonians", "2thess"], ["1timothy", "1tim"],
  ["2timothy", "2tim"], ["titus"], ["philemon", "phlm"], ["hebrews", "heb"], ["james", "jas"],
  ["1peter", "1pet"], ["2peter", "2pet"], ["1john", "1jn"], ["2john", "2jn"], ["3john", "3jn"],
  ["jude"], ["revelation", "rev"],
];

function looseNames(book: BookInfo, index: number): string[] {
  const out = [...(ENGLISH_NAMES[index] ?? [])];
  const { name } = book;
  if (/\d/.test(name)) return out; // 요한1서 — 「요한1」을 받으면 「요한13:4」(요한복음 13장)가 잘못 읽힌다
  // 「마태복음」 → 마태 · 「로마서」 → 로마 · 「창세기」 → 창세 · 「사도행전」 → 사도
  for (const tail of ["복음", "행전", "서", "기"]) {
    if (name.endsWith(tail) && name.length - tail.length >= 2) out.push(name.slice(0, -tail.length));
  }
  // 「이사야」 → 이사야서 · 「미가」 → 미가서 (예언서 · 역사서를 「~서」로 부르는 습관)
  if (!/(상|하|록|편|음|전|서|기|아가|애가)$/.test(name)) out.push(`${name}서`);
  return out;
}

const STRICT = new Set(BOOK_TOKENS.map(([token]) => token));
/** [띄어쓰기 없는 소문자 토큰, 책, 느슨한 이름인가] — 길이 내림차순(최장 일치) */
const INPUT_TOKENS: Array<[string, BookInfo, boolean]> = [
  ...BOOK_TOKENS.map(([token, book]): [string, BookInfo, boolean] => [token.toLowerCase(), book, false]),
  ...BOOKS.flatMap((book, i) =>
    looseNames(book, i)
      .filter((t) => !STRICT.has(t))
      .map((t): [string, BookInfo, boolean] => [t, book, true]),
  ),
].sort((a, b) => b[0].length - a[0].length);

/** 한 장뿐인 책 — 「유 3」은 3장이 아니라 1장 3절 */
const SINGLE_CHAPTER = new Set(["옵", "몬", "요이", "요삼", "유"]);

/**
 * 입력 다듬기 — NFC · 전각 숫자·기호(３ ： ～ －) → 반각 · 감싼 괄호와 위키링크(`[[요3_16]]`) 벗기기 ·
 * 끝에 붙은 문장부호(「요3:16.」 · 치는 중인 「요3:16-」) 떼기
 */
export function normalizeRefInput(input: string): string {
  let q = input
    .normalize("NFC")
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[：﹕]/g, ":")
    .replace(/[～〜∼]/g, "~")
    .replace(/[－﹣‐‑]/g, "-")
    .trim();
  const wiki = q.match(/^\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]$/);
  if (wiki) q = wiki[1].trim();
  return q.replace(/^[\s([{<「『《]+/, "").replace(/[\s)\]}>」』》.,;:\-~–—]+$/, "");
}

/**
 * 책 토큰을 띄어쓰기에 상관없이 찾는다 — 「요한 1서 1:9」 · 「고린도 전서 13:4」 · 「1 John 4:8」.
 * 돌려주는 rest는 원래 글에서 책 이름 다음부터.
 */
function matchBookTokens(query: string): Array<{ book: BookInfo; rest: string; loose: boolean }> {
  const lower = query.toLowerCase();
  const compact = lower.replace(/\s+/g, "");
  const out: Array<{ book: BookInfo; rest: string; loose: boolean }> = [];
  let strictFound = false;
  for (const [token, book, loose] of INPUT_TOKENS) {
    if (!compact.startsWith(token)) continue;
    if (loose ? out.some((m) => m.loose) : strictFound) continue; // 종류마다 가장 긴 것 하나
    // 원래 글에서 토큰 길이만큼(공백은 세지 않고) 건너뛴 자리
    let i = 0;
    for (let n = 0; n < token.length; i++) if (!/\s/.test(lower[i])) n++;
    // 영문 이름은 낱말이 끝나야 한다 — 「mark」가 「marketplace 3」에 걸리지 않게
    if (/[a-z]$/.test(token) && /[a-z]/.test(lower[i] ?? "")) continue;
    out.push({ book, rest: query.slice(i), loose });
    if (!loose) strictFound = true;
  }
  return out; // 긴 토큰 먼저 — 느슨한 이름이 더 길면 그것부터 시도
}

/** 장·절 부분 문법: "3" / "3장" / "23편" / "3:16" / "3_16" / "3장 16절" / "3:16-20" */
const CHAPTER_VERSE_RE =
  /^(\d+)(?:\s*[장편:._]|\s)?\s*(\d+)?\s*절?\s*(?:[-~–—]\s*(\d+)\s*절?)?$/;

/** 장 경계를 넘는 범위: "3:36-4:2", "3장 36절-4장 2절" */
const CROSS_CHAPTER_RE =
  /^(\d+)\s*[장:._]\s*(\d+)\s*절?\s*[-~–—]\s*(\d+)\s*[장:._]\s*(\d+)\s*절?$/;

/**
 * 참조 문자열을 파싱한다.
 * 지원: "요3:16", "요3_16", "요3장16절", "요한복음 3장 16절", "요3:16-20",
 *       "요3"/"요3장"/"시23편"(장 전체)
 */
export function parseReference(input: string): ParseResult {
  const query = normalizeRefInput(input);
  if (!query) return { ok: false, reason: "", kind: "reference" };

  // 1) 책 토큰 최장 일치 (요일4:9가 요+일로 쪼개지지 않도록 길이 내림차순), 띄어쓰기 무시
  const candidates = matchBookTokens(query);
  if (candidates.length === 0) {
    const suggestion = suggestBook(query);
    return {
      ok: false,
      reason: suggestion
        ? `책 이름을 인식하지 못했습니다. 혹시 "${suggestion}"인가요?`
        : "책 이름을 인식하지 못했습니다 (예: 요3:16, 시23편)",
      kind: "unrecognized",
    };
  }
  // 느슨한 이름(「요한 3:16」의 요한)은 장·절까지 제대로 읽힐 때만 쓴다 — 아니면 정식 토큰의 결과(없으면 단어 검색)
  let strictResult: ParseResult | null = null;
  for (const c of candidates) {
    const result = parseChapterVerse(c.book, c.rest);
    if (result.ok) return result;
    if (!c.loose) strictResult = result;
  }
  return (
    strictResult ?? {
      ok: false,
      reason: "책 이름을 인식하지 못했습니다 (예: 요3:16, 시23편)",
      kind: "unrecognized",
    }
  );
}

/** 책 이름 다음 글(「3:16-20」 · 「3장 16절부터 18절까지」)을 장·절로 */
function parseChapterVerse(book: BookInfo, afterBook: string): ParseResult {
  // 2) 나머지에서 장·절 파싱
  const rest = afterBook
    .replace(/^[\s.]+/, "")
    .replace(/제\s*(?=\d)/g, "") // 「제3장」
    .replace(/\s*(?:부터|에서)\s*/g, "-") // 「16절부터 18절까지」
    .replace(/\s*까지$/, "")
    .replace(/(\d)\s*(?:상반절|하반절|상|하|[abAB])(?=$|[\s\-~–—절])/g, "$1") // 「16상」 · 「16a」
    .replace(/\s*이하$/, "")
    .trim();
  if (!rest) {
    return { ok: false, reason: "장·절을 입력해주세요 (예: 요3:16, 시23편)", kind: "reference" };
  }

  const cross = rest.match(CROSS_CHAPTER_RE);
  if (cross) {
    const chapter = parseInt(cross[1], 10);
    const verseStart = parseInt(cross[2], 10);
    const chapterEnd = parseInt(cross[3], 10);
    const verseEnd = parseInt(cross[4], 10);
    if (chapterEnd < chapter) {
      return { ok: false, reason: "끝 장이 시작 장보다 앞설 수 없습니다", kind: "reference" };
    }
    if (chapterEnd === chapter) {
      if (verseEnd < verseStart) {
        return { ok: false, reason: "끝 절이 시작 절보다 앞설 수 없습니다", kind: "reference" };
      }
      return {
        ok: true,
        ref: { abbrev: book.abbrev, bookName: book.name, chapter, verseStart, verseEnd },
      };
    }
    if (chapter < 1 || verseStart < 1 || verseEnd < 1) {
      return { ok: false, reason: "장·절은 1 이상이어야 합니다", kind: "reference" };
    }
    return {
      ok: true,
      ref: {
        abbrev: book.abbrev,
        bookName: book.name,
        chapter,
        verseStart,
        chapterEnd,
        verseEnd,
      },
    };
  }

  const m = rest.match(CHAPTER_VERSE_RE);
  if (!m) {
    // "사랑"처럼 단일 글자 약자("사"=이사야) 뒤에 일반 단어가 이어진 경우는
    // 참조가 아니라 키워드 질의다 — 남은 문자열에 문자가 있으면 unrecognized.
    return {
      ok: false,
      reason: `장·절 형식을 인식하지 못했습니다: "${rest}"`,
      kind: /[가-힣a-zA-Z]/.test(rest) ? "unrecognized" : "reference",
    };
  }

  let chapter = parseInt(m[1], 10);
  let verseStart = m[2] ? parseInt(m[2], 10) : undefined;
  const verseEnd = m[3] ? parseInt(m[3], 10) : undefined;

  // 장 없이 「3절」 — 한 장뿐인 책이면 1장 3절, 아니면 장을 물어본다(3장 전체로 읽지 않는다)
  const verseOnly = verseStart === undefined && /^\d+\s*절/.test(rest);
  if (verseStart === undefined && SINGLE_CHAPTER.has(book.abbrev) && (verseOnly || chapter > 1 || verseEnd !== undefined)) {
    // 「유 3」 · 「몬 6」 · 「요삼 2-4」 — 숫자 하나는 절
    verseStart = chapter;
    chapter = 1;
  } else if (verseOnly) {
    return {
      ok: false,
      reason: `장을 함께 입력해주세요 (예: ${book.abbrev}${chapter}:1 또는 ${book.abbrev}1:${chapter})`,
      kind: "reference",
    };
  }

  if (verseEnd !== undefined && verseStart === undefined) {
    return { ok: false, reason: "범위는 절 단위로만 지원합니다 (예: 요3:16-20)", kind: "reference" };
  }
  if (verseStart !== undefined && verseEnd !== undefined && verseEnd < verseStart) {
    return { ok: false, reason: "끝 절이 시작 절보다 앞설 수 없습니다", kind: "reference" };
  }
  if (chapter < 1 || (verseStart !== undefined && verseStart < 1)) {
    return { ok: false, reason: "장·절은 1 이상이어야 합니다", kind: "reference" };
  }

  return {
    ok: true,
    ref: {
      abbrev: book.abbrev,
      bookName: book.name,
      chapter,
      verseStart,
      verseEnd: verseEnd ?? verseStart,
    },
  };
}

/** 여러 참조를 나누는 글자 — 쌍반점 · 쉼표(전각 포함) · 모점 · 가운뎃점(「마28:19·20」) */
const LIST_SEPARATOR_RE = /[;,；，、·ㆍ]/;
/** 장 범위 — 「8-9」 · 「8장-9장」 · 「8~9장」 (절 없이) */
const CHAPTER_RANGE_RE = /^(\d+)\s*[장편]?\s*[-~–—]\s*(\d+)\s*[장편]?$/;

/** 「롬8-9」 · 「시 23편~25편」 → 장 전체 참조 여럿. 장 범위 꼴이 아니면 null */
function parseChapterRange(input: string): BibleReference[] | null {
  const query = normalizeRefInput(input);
  for (const c of matchBookTokens(query)) {
    if (SINGLE_CHAPTER.has(c.book.abbrev)) continue; // 「유 3-5」는 절
    const m = c.rest.replace(/^[\s.]+/, "").replace(/제\s*(?=\d)/g, "").match(CHAPTER_RANGE_RE);
    if (!m) continue;
    const from = parseInt(m[1], 10);
    const to = parseInt(m[2], 10);
    if (from < 1 || to <= from || to - from >= MAX_LIST_REFS) return null;
    const refs: BibleReference[] = [];
    for (let chapter = from; chapter <= to; chapter++) {
      refs.push({ abbrev: c.book.abbrev, bookName: c.book.name, chapter });
    }
    return refs;
  }
  return null;
}
/** 한 번에 받을 참조 수 상한 — 실수로 긴 글을 붙여 넣어도 수백 개를 읽지 않게 */
export const MAX_LIST_REFS = 30;

export type ListParseResult =
  | {
      ok: true;
      refs: BibleReference[];
      /** 아직 다 치지 않은 마지막 조각(「요3:16, 롬」의 「롬」) — 앞의 참조들은 그대로 보여 준다 */
      pending?: string;
    }
  | { ok: false; reason: string; kind: ParseFailKind };

/**
 * 여러 참조를 한 번에 — 「요3:16; 롬8:28」 · 「요3:16, 롬8:28」 · 「마5:3,5,7-9」(같은 장의 떨어진 절) ·
 * 「마5:3, 6:1」(같은 책의 다른 장) · 「시23, 24」(장 전체 여럿).
 *
 * 책 이름이 없는 조각은 앞 참조를 잇는다: 「장:절」 꼴이면 같은 책, 숫자뿐이면 앞이 절이었을 때 같은 장의 절,
 * 앞이 장 전체였을 때 같은 책의 장. 나눔 글자가 없으면 parseReference와 같다.
 * 첫 조각이 참조가 아니면 그 실패를 그대로 돌려준다(「믿음, 소망, 사랑」은 단어 검색으로 간다).
 */
export function parseReferenceList(input: string): ListParseResult {
  const query = input.normalize("NFC").trim();
  const range = parseChapterRange(query);
  if (range) return { ok: true, refs: range };
  if (!LIST_SEPARATOR_RE.test(query)) {
    const single = parseReference(query);
    return single.ok ? { ok: true, refs: [single.ref] } : single;
  }
  // 숫자가 하나도 없으면 참조 목록이 아니다 — 「나, 너」 · 「믿음·소망·사랑」은 단어 검색
  if (!/[\d０-９]/.test(query)) {
    return { ok: false, reason: "장·절을 입력해주세요 (예: 요3:16, 롬8:28)", kind: "unrecognized" };
  }
  const parts = query
    .split(LIST_SEPARATOR_RE)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return { ok: false, reason: "", kind: "reference" };

  /** 조각 하나 — 장 범위면 여러 참조, 아니면 참조 하나 */
  const parsePart = (text: string): { refs: BibleReference[] } | Extract<ParseResult, { ok: false }> => {
    const chapters = parseChapterRange(text);
    if (chapters) return { refs: chapters };
    const one = parseReference(text);
    return one.ok ? { refs: [one.ref] } : one;
  };

  const refs: BibleReference[] = [];
  const seen = new Set<string>();
  let pending: string | undefined;
  let prev: BibleReference | null = null;

  for (let i = 0; i < parts.length; i++) {
    const part = normalizeRefInput(parts[i]);
    if (!part) continue;
    let parsed = parsePart(part);
    if (!("refs" in parsed) && prev && /^\d/.test(part)) {
      // 책 이름 없이 숫자로 시작 — 앞 참조의 책(과 장)을 잇는다
      const fullForm = /^\d+\s*[장편:._]/.test(part);
      const sameChapterVerse = !fullForm && prev.verseStart !== undefined;
      parsed = parsePart(
        sameChapterVerse
          ? `${prev.abbrev}${prev.chapterEnd ?? prev.chapter}:${part}`
          : `${prev.abbrev}${part}`,
      );
    }
    if (!("refs" in parsed)) {
      if (i === 0) return parsed;
      if (i === parts.length - 1) {
        pending = part; // 치는 중인 마지막 조각 — 앞의 참조들은 살린다
        break;
      }
      return {
        ok: false,
        reason: `"${part}" 부분을 인식하지 못했습니다 (예: 요3:16, 롬8:28 / 마5:3,5,7)`,
        kind: "reference",
      };
    }
    for (const ref of parsed.refs) {
      prev = ref;
      const key = `${ref.abbrev}|${ref.chapter}|${ref.verseStart ?? ""}|${ref.chapterEnd ?? ""}|${
        ref.verseEnd ?? ""
      }`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(ref);
    }
    if (refs.length > MAX_LIST_REFS) {
      return {
        ok: false,
        reason: `한 번에 ${MAX_LIST_REFS}개까지 찾을 수 있습니다 — 나눠서 입력해 주세요`,
        kind: "reference",
      };
    }
  }
  if (refs.length === 0) return { ok: false, reason: "", kind: "reference" };
  return pending ? { ok: true, refs, pending } : { ok: true, refs };
}

/** 여러 참조의 표시 이름 — 「요한복음 3:16 · 로마서 8:28」 */
export function formatReferenceList(refs: Parameters<typeof formatReference>[0][]): string {
  return refs.map(formatReference).join(" · ");
}

/** 오타 입력에 대해 앞글자가 겹치는 책 이름 후보 제안 */
function suggestBook(query: string): string | undefined {
  const head = query.slice(0, 2);
  if (!/[가-힣]/.test(head[0] ?? "")) return undefined;
  const hit = BOOKS.find(
    (b) => b.name.startsWith(head[0]) || b.abbrev.startsWith(head[0]),
  );
  return hit?.name;
}

/** 구절 노트 파일명("롬5_8")을 참조로 변환. 관련구절 칩 표시용. */
export function parseLinkTarget(target: string): BibleReference | null {
  const m = target.trim().match(/^([가-힣]+)(\d+)_(\d+)$/);
  if (!m) return null;
  const book = BOOK_BY_ABBREV.get(m[1]);
  if (!book) return null;
  const verse = parseInt(m[3], 10);
  return {
    abbrev: book.abbrev,
    bookName: book.name,
    chapter: parseInt(m[2], 10),
    verseStart: verse,
    verseEnd: verse,
  };
}

/** 표시용 정규화 문자열: "요한복음 3:16-20" / "시편 23편" / "요한복음 3:36-4:2" */
export function formatReference(ref: {
  bookName: string;
  chapter: number;
  verseStart?: number;
  verseEnd?: number;
  chapterEnd?: number;
}): string {
  const unit = ref.bookName === "시편" ? "편" : "장";
  if (ref.chapterEnd !== undefined && ref.chapterEnd !== ref.chapter) {
    return `${ref.bookName} ${ref.chapter}:${ref.verseStart}-${ref.chapterEnd}:${ref.verseEnd}`;
  }
  if (ref.verseStart === undefined) return `${ref.bookName} ${ref.chapter}${unit}`;
  if (ref.verseEnd === undefined || ref.verseEnd === ref.verseStart) {
    return `${ref.bookName} ${ref.chapter}:${ref.verseStart}`;
  }
  return `${ref.bookName} ${ref.chapter}:${ref.verseStart}-${ref.verseEnd}`;
}
