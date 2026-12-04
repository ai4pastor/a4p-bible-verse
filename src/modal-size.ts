/**
 * 성경 구절 창 크기 — 가장자리를 끌어서 정하거나 설정에서 고른다 (옵시디언 비의존 순수 모듈).
 * 폭 0 = 기본 폭(styles.css의 780px, 미리보기가 열리면 1150px), 높이 0 = 내용에 맞춰 늘어남.
 * 저장값은 px 그대로 두고, 그 화면 안으로 맞추는 일은 styles.css(96vw · 90vh 상한)가 한다 — 큰 모니터에서
 * 정한 크기를 노트북에서 열어도 화면 밖으로 나가지 않는다.
 */

export interface ModalSize {
  width: number;
  height: number;
}

export const MODAL_MIN_WIDTH = 520;
export const MODAL_MIN_HEIGHT = 300;
/** 미리보기가 열릴 때 넓어지는 폭 — styles.css `.bible-verse-modal-expanded`와 같은 값 */
export const MODAL_EXPANDED_WIDTH = 1150;
/** 화면에서 차지할 수 있는 가장 큰 비율 — styles.css의 96vw · 90vh와 같은 값 */
export const MODAL_MAX_VW = 0.96;
export const MODAL_MAX_VH = 0.9;
/** 「화면 가득」 — 어떤 화면에서도 상한(96vw · 90vh)에 닿는 값 */
export const MODAL_FULL = 10000;

export const DEFAULT_MODAL_SIZE: ModalSize = { width: 0, height: 0 };

export interface ModalSizePreset {
  id: string;
  label: string;
  size: ModalSize;
}

export const MODAL_SIZE_PRESETS: ModalSizePreset[] = [
  { id: "default", label: "기본 (내용에 맞춤)", size: { width: 0, height: 0 } },
  { id: "wide", label: "넓게", size: { width: 1000, height: 0 } },
  { id: "large", label: "크게", size: { width: 1200, height: 760 } },
  { id: "full", label: "화면 가득", size: { width: MODAL_FULL, height: MODAL_FULL } },
];

function sanitizeAxis(raw: unknown, min: number): number {
  const n = typeof raw === "number" ? raw : Number.NaN;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MODAL_FULL, Math.max(min, Math.round(n)));
}

/** 저장값 보정 — 숫자가 아니거나 0 이하면 0(기본), 너무 작으면 최소 크기로 */
export function sanitizeModalSize(width: unknown, height: unknown): ModalSize {
  return {
    width: sanitizeAxis(width, MODAL_MIN_WIDTH),
    height: sanitizeAxis(height, MODAL_MIN_HEIGHT),
  };
}

/** 어느 쪽을 끄는가 — e·w 좌우 가장자리(폭만), s 아래 가장자리(높이만), se 오른쪽 아래 모서리(둘 다) */
export type ResizeEdge = "e" | "w" | "s" | "se";

export interface DragStart {
  /** 끌기 시작할 때 창의 화면 좌표 */
  left: number;
  top: number;
  width: number;
  height: number;
  /** 끌기 전 저장값 — 끌지 않는 축은 이 값을 지킨다 */
  size: ModalSize;
}

/**
 * 끄는 동안의 크기. 창은 가로 가운데 정렬 · 위쪽 고정이라, 가장자리가 포인터를 따라오려면
 * 폭은 「가운데에서 포인터까지」의 두 배, 높이는 「창 위쪽에서 포인터까지」다.
 */
export function dragModalSize(
  start: DragStart,
  edge: ResizeEdge,
  pointerX: number,
  pointerY: number,
  viewportW: number,
  viewportH: number,
): ModalSize {
  const center = start.left + start.width / 2;
  const clamp = (value: number, min: number, max: number) =>
    Math.round(Math.max(Math.min(min, max), Math.min(value, max)));
  let { width, height } = start.size;
  if (edge === "e" || edge === "se") {
    width = clamp(2 * (pointerX - center), MODAL_MIN_WIDTH, viewportW * MODAL_MAX_VW);
  } else if (edge === "w") {
    width = clamp(2 * (center - pointerX), MODAL_MIN_WIDTH, viewportW * MODAL_MAX_VW);
  }
  if (edge === "s" || edge === "se") {
    height = clamp(pointerY - start.top, MODAL_MIN_HEIGHT, viewportH * MODAL_MAX_VH);
  }
  return { width, height };
}

/** 저장값과 같은 프리셋 id — 끌어서 정한 크기면 null */
export function matchModalPreset(size: ModalSize): string | null {
  return (
    MODAL_SIZE_PRESETS.find((p) => p.size.width === size.width && p.size.height === size.height)
      ?.id ?? null
  );
}

/** 설정 화면에 보일 크기 설명 */
export function describeModalSize(size: ModalSize): string {
  const axis = (value: number) => (value >= MODAL_FULL ? "화면 가득" : String(value));
  if (size.width <= 0 && size.height <= 0) return "기본 크기";
  if (size.height <= 0) return `폭 ${axis(size.width)} · 높이는 내용에 맞춤`;
  if (size.width <= 0) return `폭 기본 · 높이 ${axis(size.height)}`;
  return `${axis(size.width)} × ${axis(size.height)}`;
}
