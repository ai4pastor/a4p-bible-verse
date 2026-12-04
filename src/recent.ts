/**
 * 최근 찾은 구절·단어 — 빈 화면에 칩으로 보여 주어 다시 치지 않고 이어 간다 (옵시디언 비의존 순수 모듈).
 * 삽입·복사했거나 결과를 본 채 창을 닫은 검색만 남긴다(글자를 치는 중간 단계는 남기지 않음).
 */

export interface RecentSearch {
  /** 검색창에 다시 넣을 글자 */
  query: string;
  /** 칩에 보일 이름 — 참조는 「요한복음 3:16」, 단어 검색은 친 글자 그대로 */
  label: string;
  /** 단어(본문) 검색인지 — 칩 모양을 달리한다 */
  keyword?: boolean;
}

export const RECENT_MAX = 8;

/** 같은 검색인지 비교할 열쇠 — NFC · 앞뒤 공백 · 연속 공백 · 영문 대소문자 무시 */
export function recentKey(query: string): string {
  return query.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** 맨 앞에 더한다 — 같은 검색이 이미 있으면 그 자리 것을 빼고 맨 앞으로. 항상 새 배열 */
export function addRecent(
  list: readonly RecentSearch[],
  item: RecentSearch,
  max = RECENT_MAX,
): RecentSearch[] {
  const query = item.query.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!query) return [...list];
  const key = recentKey(query);
  const next: RecentSearch = { query, label: item.label.trim() || query };
  if (item.keyword) next.keyword = true;
  return [next, ...list.filter((it) => recentKey(it.query) !== key)].slice(0, Math.max(0, max));
}

/** 저장소에서 읽은 값 보정 — 모양이 다른 항목은 버린다(오류 대신 빈 목록) */
export function sanitizeRecents(raw: unknown, max = RECENT_MAX): RecentSearch[] {
  if (!Array.isArray(raw)) return [];
  let out: RecentSearch[] = [];
  // 뒤에서부터 더해 원래 순서(최근 것이 앞)를 지킨다
  for (let i = raw.length - 1; i >= 0; i--) {
    const it = raw[i] as Partial<RecentSearch> | null;
    if (!it || typeof it.query !== "string") continue;
    out = addRecent(
      out,
      {
        query: it.query,
        label: typeof it.label === "string" ? it.label : it.query,
        keyword: it.keyword === true,
      },
      max,
    );
  }
  return out;
}
