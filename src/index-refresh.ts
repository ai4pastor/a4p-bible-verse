import { IndexEntry } from "./types";

/**
 * 저장해 둔 본문 인덱스를 지금 볼트에 맞춰 이어 쓰는 계획 (옵시디언 비의존 순수 모듈).
 *
 * 예전에는 구절 노트가 하나라도 바뀌면(파일 수·가장 늦은 수정 시각이 다르면) 저장본 전체를 버리고
 * 3만 개를 다시 읽었다 — 노트를 열기만 해도 수정 날짜 속성을 고치는 플러그인(린터 등)이 있는 볼트에서는
 * 옵시디언을 켤 때마다 「인덱스를 만들까요?」가 떴다. 이제는 노트마다 수정 시각을 견주어
 * 그대로인 절은 저장본을 쓰고, 바뀌었거나 새로 생긴 절만 다시 읽는다.
 */

export interface FileStamp {
  path: string;
  mtime: number;
}

export interface RefreshPlan {
  /** files와 같은 순서 — 저장본을 그대로 쓸 절(수정 시각을 채워 넣음), 다시 읽어야 하면 null */
  kept: Array<IndexEntry | null>;
  /** 다시 읽을 파일의 files 안 자리 (바뀐 절 + 새로 생긴 절) */
  toRead: number[];
  /** 저장본에는 있는데 볼트에서 사라진 절 수 */
  removed: number;
  /** 수정 시각이 없던 옛 저장본 항목을 그대로 쓴 수 — 0보다 크면 새 형식으로 다시 저장한다 */
  upgraded: number;
}

/**
 * @param files 지금 볼트의 구절 노트 (인덱스에 담을 순서 = 정경 순)
 * @param cached 저장본의 항목들
 * @param legacyMaxMtime 옛 저장본(항목에 수정 시각 없음)을 만들 때의 「가장 늦은 수정 시각」 —
 *   그보다 늦게 고쳐진 노트만 다시 읽는다
 */
export function planIndexRefresh(
  files: readonly FileStamp[],
  cached: readonly IndexEntry[],
  legacyMaxMtime: number,
): RefreshPlan {
  // 볼트에서 짝을 찾으면 빼 나간다 — 끝까지 남은 것이 사라진 절
  const rest = new Map<string, IndexEntry>();
  for (const entry of cached) {
    if (entry && typeof entry.path === "string") rest.set(entry.path, entry);
  }

  const kept: Array<IndexEntry | null> = [];
  const toRead: number[] = [];
  let upgraded = 0;
  files.forEach((file, i) => {
    const entry = rest.get(file.path);
    if (entry) rest.delete(file.path);
    const hasMtime = typeof entry?.mtime === "number";
    const unchanged =
      !!entry && (hasMtime ? entry.mtime === file.mtime : file.mtime <= legacyMaxMtime);
    if (!entry || !unchanged) {
      kept.push(null);
      toRead.push(i);
      return;
    }
    if (!hasMtime) upgraded++;
    kept.push(hasMtime ? entry : { ...entry, mtime: file.mtime });
  });

  return { kept, toRead, removed: rest.size, upgraded };
}

/** 이보다 많은 노트를 다시 읽어야 하면 처음 만들 때처럼 먼저 묻는다 (패키지를 새로 깔았거나 동기화가 한꺼번에 들어온 경우) */
export const REFRESH_CONFIRM_LIMIT = 2000;
