/**
 * 성경 구절 창 · 설교 성경 지도 창의 글자 크기 (옵시디언 비의존 순수 모듈).
 * 값은 퍼센트(100 = 옵시디언 · 테마가 정한 크기 그대로). 두 창이 같은 값을 쓴다.
 */

export const FONT_SCALE_DEFAULT = 100;
export const FONT_SCALE_MIN = 80;
export const FONT_SCALE_MAX = 160;
export const FONT_SCALE_STEP = 10;

/** 저장값 보정 — 숫자가 아니면 기본, 범위 밖이면 끝값, 10 단위로 맞춘다 */
export function sanitizeFontScale(raw: unknown): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : FONT_SCALE_DEFAULT;
  const stepped = Math.round(n / FONT_SCALE_STEP) * FONT_SCALE_STEP;
  return Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, stepped));
}

/** 한 단계 크게(1) · 작게(-1) — 끝에서는 그대로 */
export function stepFontScale(current: number, dir: 1 | -1): number {
  return sanitizeFontScale(sanitizeFontScale(current) + dir * FONT_SCALE_STEP);
}

/** 설정 화면 · 단추에 보일 고를 수 있는 값들 */
export function fontScaleOptions(): number[] {
  const out: number[] = [];
  for (let v = FONT_SCALE_MIN; v <= FONT_SCALE_MAX; v += FONT_SCALE_STEP) out.push(v);
  return out;
}
