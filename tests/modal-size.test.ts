import { describe, expect, it } from "vitest";
import {
  MODAL_FULL,
  MODAL_MIN_HEIGHT,
  MODAL_MIN_WIDTH,
  MODAL_SIZE_PRESETS,
  describeModalSize,
  dragModalSize,
  matchModalPreset,
  sanitizeModalSize,
} from "../src/modal-size";

describe("sanitizeModalSize", () => {
  it("숫자가 아니거나 0 이하면 0(기본)", () => {
    expect(sanitizeModalSize(undefined, null)).toEqual({ width: 0, height: 0 });
    expect(sanitizeModalSize("1000", Number.NaN)).toEqual({ width: 0, height: 0 });
    expect(sanitizeModalSize(-5, 0)).toEqual({ width: 0, height: 0 });
  });
  it("너무 작으면 최소 크기, 소수는 반올림", () => {
    expect(sanitizeModalSize(100, 50)).toEqual({ width: MODAL_MIN_WIDTH, height: MODAL_MIN_HEIGHT });
    expect(sanitizeModalSize(1000.6, 700.2)).toEqual({ width: 1001, height: 700 });
  });
  it("터무니없이 큰 값은 「화면 가득」으로", () => {
    expect(sanitizeModalSize(1e9, 1e9)).toEqual({ width: MODAL_FULL, height: MODAL_FULL });
  });
});

describe("dragModalSize", () => {
  // 화면 1440×900, 창은 가로 가운데(330~1110) · 위 54
  const start = { left: 330, top: 54, width: 780, height: 200, size: { width: 0, height: 0 } };
  it("오른쪽 가장자리 — 가운데에서 포인터까지의 두 배가 폭, 높이는 그대로", () => {
    expect(dragModalSize(start, "e", 1220, 500, 1440, 900)).toEqual({ width: 1000, height: 0 });
  });
  it("왼쪽 가장자리 — 왼쪽으로 끌면 넓어진다", () => {
    expect(dragModalSize(start, "w", 220, 500, 1440, 900)).toEqual({ width: 1000, height: 0 });
  });
  it("아래 가장자리 — 높이만", () => {
    expect(dragModalSize(start, "s", 0, 654, 1440, 900)).toEqual({ width: 0, height: 600 });
  });
  it("모서리 — 폭과 높이 모두", () => {
    expect(dragModalSize(start, "se", 1220, 654, 1440, 900)).toEqual({ width: 1000, height: 600 });
  });
  it("최소 크기와 화면 상한 안으로", () => {
    expect(dragModalSize(start, "se", 730, 60, 1440, 900)).toEqual({
      width: MODAL_MIN_WIDTH,
      height: MODAL_MIN_HEIGHT,
    });
    expect(dragModalSize(start, "se", 5000, 5000, 1440, 900)).toEqual({ width: 1382, height: 810 });
  });
  it("끌지 않는 축은 저장값을 지킨다", () => {
    const sized = { ...start, size: { width: 1200, height: 760 } };
    expect(dragModalSize(sized, "s", 0, 654, 1440, 900)).toEqual({ width: 1200, height: 600 });
    expect(dragModalSize(sized, "e", 1220, 0, 1440, 900)).toEqual({ width: 1000, height: 760 });
  });
});

describe("matchModalPreset · describeModalSize", () => {
  it("프리셋과 같으면 그 id, 끌어서 정한 크기는 null", () => {
    for (const p of MODAL_SIZE_PRESETS) expect(matchModalPreset(p.size)).toBe(p.id);
    expect(matchModalPreset({ width: 1100, height: 720 })).toBeNull();
  });
  it("크기 설명", () => {
    expect(describeModalSize({ width: 0, height: 0 })).toBe("기본 크기");
    expect(describeModalSize({ width: 1000, height: 0 })).toBe("폭 1000 · 높이는 내용에 맞춤");
    expect(describeModalSize({ width: 0, height: 600 })).toBe("폭 기본 · 높이 600");
    expect(describeModalSize({ width: 1100, height: 720 })).toBe("1100 × 720");
    expect(describeModalSize({ width: MODAL_FULL, height: MODAL_FULL })).toBe("화면 가득 × 화면 가득");
  });
});
