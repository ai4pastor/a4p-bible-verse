import { BOOK_BY_ABBREV } from "./books";
import { IndexEntry, Version } from "./types";

/**
 * 본문 키워드 검색 — obsidian 미의존 순수 모듈.
 *
 * 3단계 파이프라인:
 *  1) exact   — 모든 토큰이 부분 문자열로 존재(AND), 정경 순
 *  2) partial — 토큰이 2개 이상이고 일부만 일치할 때 관련성 점수 순
 *  3) fuzzy   — 1·2가 0건일 때 문자 bigram 포함률로 근사 매칭 (오타 보정)
 *
 * 따옴표로 묶은 구절(`"내 안에 그리스도"`)이 있으면 1단계만 — 그 말이 그대로 든 절만 찾는다.
 *
 * 한국어는 조사·활용 변화를 부분 문자열 매칭이 흡수하므로("사랑" ⊂ "사랑하사")
 * 형태소 분석 없이 substring 매칭으로 충분하다. 32,900절 선형 스캔 ≈ 수 ms.
 */

/** 유사(partial) 결과 상한 — 보조 결과라 무제한이면 노이즈. exact는 잘리지 않는다 */
const DEFAULT_PARTIAL_LIMIT = 50;
/** 질의 bigram 중 절에 존재해야 하는 비율 (fuzzy 임계값) */
const FUZZY_THRESHOLD = 0.5;
const FUZZY_LIMIT = 20;
/** 토큰당 하이라이트 수집 상한 (한 절 안에서) */
const MAX_RANGES_PER_TOKEN = 8;

export interface SearchHit {
  entry: IndexEntry;
  /** 매칭이 일어난 역본 (전체 역본 검색 시 뱃지 표시용) */
  version: Version;
  score: number;
  tier: "exact" | "partial" | "fuzzy";
  /** version 본문 기준 [시작, 끝) 하이라이트 범위 — 정렬·병합됨. fuzzy는 빈 배열 */
  matchedRanges: Array<[number, number]>;
}

export interface SearchOptions {
  /** 검색할 역본 (우선순위 순 — 첫 역본이 현재 표시 역본) */
  versions: Version[];
  /** 유사(partial) 결과 상한 — exact는 항상 전부 반환된다 */
  partialLimit?: number;
}

export interface SearchOutcome {
  hits: SearchHit[];
  /** 완전 일치(exact) 절 수 */
  exactTotal: number;
  /** 유사(partial) 절 수 — 상한(partialLimit)으로 자르기 전. hits 안의 유사 결과보다 크면 잘린 것 */
  partialTotal: number;
  /** 따옴표로 묶은 구절 검색이었다 — 유사 결과·오타 보정 없이 그 말이 그대로 든 절만 */
  phrase: boolean;
}

/**
 * 인덱스에 구약/신약 절이 존재하는지 — 한쪽만 등록된 볼트의 검색 범위 안내용.
 * 엔트리가 정경 순 정렬(불변식)이므로 첫/마지막 엔트리만 보면 O(1)로 판정된다.
 */
export function indexCoverage(entries: readonly IndexEntry[]): Record<"구약" | "신약", boolean> {
  if (entries.length === 0) return { 구약: false, 신약: false };
  const first = BOOK_BY_ABBREV.get(entries[0].abbrev)?.testament;
  const last = BOOK_BY_ABBREV.get(entries[entries.length - 1].abbrev)?.testament;
  return { 구약: first === "구약", 신약: last === "신약" };
}

/** 인덱스 빌드 시 본문 1회 정규화: 개행·연속 공백 → 공백, NFC */
export function normalizeText(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** 따옴표 — 곧은 것과 둥근 것(한글 자판·붙여넣기)을 같이 본다 */
const QUOTE_RE = /["“”„‟＂]/;
const QUOTED_RE = /["“”„‟＂]([^"“”„‟＂]*)["“”„‟＂]?/g;
/** 낱말 앞뒤에 붙은 문장부호 — 「믿음, 소망, 사랑」처럼 쉼표로 나눠 쳐도 찾게 한다 */
const EDGE_PUNCT_RE = /^[\s,.;:!?·…'‘’()[\]{}<>「」『』]+|[\s,.;:!?·…'‘’()[\]{}<>「」『』]+$/g;

export interface ParsedQuery {
  /** 찾을 말 — 따옴표로 묶은 구절은 띄어쓰기째 한 토큰 */
  tokens: string[];
  /**
   * 따옴표로 묶은 구절이 있다 — 그 말이 **그대로** 든 절만 찾는다
   * (일부 단어만 든 유사 결과·오타 보정 없음)
   */
  phrase: boolean;
}

/**
 * 질의 → 토큰. NFC · 영문 소문자화 · 공백 분리 · 낱말 앞뒤 문장부호 떼기.
 * `"내 안에 그리스도"`처럼 따옴표로 묶으면 그 구절이 통째로 한 토큰이 된다(닫는 따옴표가 없어도 끝까지).
 */
export function parseQuery(query: string): ParsedQuery {
  const text = query.normalize("NFC").toLowerCase();
  const tokens: string[] = [];
  // 끝에 붙은 낱자(「사랑ㅎ」 — 한글을 치는 중)는 뗀다: 본문에 낱자는 없으니, 글자가 완성될 때까지 앞 낱말로 찾는다
  const add = (raw: string) => {
    const t = raw.replace(/[ㄱ-ㅎㅏ-ㅣ]+$/, "").trim();
    if (t && !tokens.includes(t)) tokens.push(t);
  };
  if (!QUOTE_RE.test(text)) {
    for (const raw of text.split(/\s+/)) add(raw.replace(EDGE_PUNCT_RE, ""));
    return { tokens, phrase: false };
  }
  let phrase = false;
  let rest = "";
  let pos = 0;
  QUOTED_RE.lastIndex = 0;
  for (let m = QUOTED_RE.exec(text); m; m = QUOTED_RE.exec(text)) {
    rest += text.slice(pos, m.index) + " ";
    pos = m.index + m[0].length;
    const inner = m[1].replace(/\s+/g, " ").trim();
    if (inner) {
      add(inner);
      phrase = true;
    }
  }
  rest += text.slice(pos);
  for (const raw of rest.split(/\s+/)) add(raw.replace(EDGE_PUNCT_RE, ""));
  return { tokens, phrase };
}

/** 질의 → 토큰 (parseQuery의 tokens) */
export function tokenize(query: string): string[] {
  return parseQuery(query).tokens;
}

/** 문자열의 문자 bigram 집합 */
function bigrams(s: string): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}

/**
 * 질의 bigram 포함률: 질의의 bigram 중 대상에 존재하는 비율 [0,1].
 * Dice 계수는 짧은 질의 대 긴 절에서 분모가 커져 쓸 수 없다 —
 * 절 검색은 "질의가 절 안에 얼마나 들어 있는가"가 관건이므로 포함률을 쓴다.
 */
export function bigramOverlap(query: string, target: string): number {
  const q = bigrams(query);
  if (q.size === 0) return query.length > 0 && target.includes(query) ? 1 : 0;
  const t = bigrams(target);
  let inter = 0;
  for (const g of q) if (t.has(g)) inter++;
  return inter / q.size;
}

interface VersionMatch {
  matched: number;
  sumLen: number;
  first: number;
  ranges: Array<[number, number]>;
}

function matchVersion(text: string, tokens: string[], hasAscii: boolean): VersionMatch {
  const hay = hasAscii ? text.toLowerCase() : text;
  let matched = 0;
  let sumLen = 0;
  let first = Infinity;
  const ranges: Array<[number, number]> = [];
  for (const token of tokens) {
    let idx = hay.indexOf(token);
    if (idx === -1) continue;
    matched++;
    sumLen += token.length;
    if (idx < first) first = idx;
    for (let n = 0; idx !== -1 && n < MAX_RANGES_PER_TOKEN; n++) {
      ranges.push([idx, idx + token.length]);
      idx = hay.indexOf(token, idx + token.length);
    }
  }
  return { matched, sumLen, first, ranges };
}

function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  if (ranges.length <= 1) return ranges;
  const sorted = ranges.slice().sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const [s, e] = sorted[i];
    const last = out[out.length - 1];
    if (s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/** 관련성 점수 — 매칭 토큰 비율이 지배 항, 짧은 절·앞쪽 매칭 우대 */
function relevanceScore(m: VersionMatch, totalTokens: number, textLen: number): number {
  const len = Math.max(textLen, 1);
  return (
    10 * (m.matched / totalTokens) +
    2 * (m.sumLen / len) +
    0.5 * (1 - Math.min(m.first, len) / len)
  );
}

export function searchVerses(
  entries: IndexEntry[],
  query: string,
  opts: SearchOptions,
): SearchOutcome {
  const { tokens, phrase } = parseQuery(query);
  const partialLimit = opts.partialLimit ?? DEFAULT_PARTIAL_LIMIT;
  if (tokens.length === 0 || opts.versions.length === 0) {
    return { hits: [], exactTotal: 0, partialTotal: 0, phrase };
  }
  const hasAscii = tokens.some((t) => /[a-z]/.test(t));

  const exact: SearchHit[] = [];
  let exactTotal = 0;
  const partial: SearchHit[] = [];

  for (const entry of entries) {
    let best: VersionMatch | null = null;
    let bestVersion: Version | null = null;
    let bestLen = 0;
    for (const v of opts.versions) {
      const text = entry.texts[v];
      if (!text) continue;
      const m = matchVersion(text, tokens, hasAscii);
      if (m.matched === 0) continue;
      if (!best || m.matched > best.matched) {
        best = m;
        bestVersion = v;
        bestLen = text.length;
      }
      if (m.matched === tokens.length) break; // 전 토큰 일치 — 더 볼 필요 없음
    }
    if (!best || !bestVersion) continue;

    const hit: SearchHit = {
      entry,
      version: bestVersion,
      score: relevanceScore(best, tokens.length, bestLen),
      tier: best.matched === tokens.length ? "exact" : "partial",
      matchedRanges: mergeRanges(best.ranges),
    };
    if (hit.tier === "exact") {
      exactTotal++;
      exact.push(hit); // entries가 정경 순이므로 그대로 정렬됨 — 잘림 없음
    } else if (tokens.length >= 2 && !phrase) {
      partial.push(hit); // 따옴표 구절 검색은 그 말이 그대로 든 절만 — 유사 결과 없음
    }
  }

  let hits = exact;
  if (partial.length > 0) {
    partial.sort((a, b) => b.score - a.score || a.entry.sortKey - b.entry.sortKey);
    hits = exact.concat(partial.slice(0, partialLimit));
  }

  if (hits.length === 0 && !phrase) {
    hits = fuzzySearch(entries, tokens, opts.versions, hasAscii);
  }
  return { hits, exactTotal, partialTotal: partial.length, phrase };
}

/** exact·partial 0건일 때만 도는 오타 보정 폴백 — 질의 bigram 포함률 기준 */
function fuzzySearch(
  entries: IndexEntry[],
  tokens: string[],
  versions: Version[],
  hasAscii: boolean,
): SearchHit[] {
  const queryJoined = tokens.join("");
  // 치는 중인 낱자(「사랑ㅎ」)는 오타가 아니다 — 글자가 완성될 때까지 기다린다(조합 중 매 입력마다 전체를 훑지 않게)
  if (/[ㄱ-ㅎㅏ-ㅣ]/.test(queryJoined)) return [];
  const qGrams = Array.from(bigrams(queryJoined));
  if (qGrams.length === 0) return [];
  // 임계값을 넘으려면 있어야 하는 bigram 수 — 못 채울 것이 분명해지면 그 절은 그만 본다
  const need = Math.ceil(qGrams.length * FUZZY_THRESHOLD);

  const hits: SearchHit[] = [];
  for (const entry of entries) {
    let bestScore = 0;
    let bestVersion: Version | null = null;
    for (const v of versions) {
      const text = entry.texts[v];
      if (!text) continue;
      const hay = hasAscii ? text.toLowerCase() : text;
      // 질의 bigram(몇 개뿐)만 절에서 찾는다 — 절마다 bigram 집합을 만들던 것보다 한 자릿수 빠르다
      let inter = 0;
      for (let i = 0; i < qGrams.length; i++) {
        if (hay.includes(qGrams[i])) inter++;
        else if (inter + (qGrams.length - 1 - i) < need) break;
      }
      const score = inter / qGrams.length;
      if (score > bestScore) {
        bestScore = score;
        bestVersion = v;
      }
    }
    if (bestScore >= FUZZY_THRESHOLD && bestVersion) {
      hits.push({
        entry,
        version: bestVersion,
        score: bestScore,
        tier: "fuzzy",
        matchedRanges: [],
      });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.entry.sortKey - b.entry.sortKey);
  return hits.slice(0, FUZZY_LIMIT);
}
