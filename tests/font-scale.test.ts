import { describe, expect, it } from "vitest";
import {
  FONT_SCALE_DEFAULT,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  fontScaleOptions,
  sanitizeFontScale,
  stepFontScale,
} from "../src/font-scale";

describe("sanitizeFontScale", () => {
  it("숫자가 아니면 기본(100)", () => {
    expect(sanitizeFontScale(undefined)).toBe(FONT_SCALE_DEFAULT);
    expect(sanitizeFontScale("120")).toBe(FONT_SCALE_DEFAULT);
    expect(sanitizeFontScale(Number.NaN)).toBe(FONT_SCALE_DEFAULT);
  });
  it("범위 밖이면 끝값, 10 단위로 맞춘다", () => {
    expect(sanitizeFontScale(10)).toBe(FONT_SCALE_MIN);
    expect(sanitizeFontScale(999)).toBe(FONT_SCALE_MAX);
    expect(sanitizeFontScale(114)).toBe(110);
    expect(sanitizeFontScale(115)).toBe(120);
  });
});

describe("stepFontScale", () => {
  it("한 단계씩 오르내리고 끝에서 멈춘다", () => {
    expect(stepFontScale(100, 1)).toBe(110);
    expect(stepFontScale(100, -1)).toBe(90);
    expect(stepFontScale(FONT_SCALE_MAX, 1)).toBe(FONT_SCALE_MAX);
    expect(stepFontScale(FONT_SCALE_MIN, -1)).toBe(FONT_SCALE_MIN);
  });
  it("이상한 값에서 시작해도 범위 안으로", () => {
    expect(stepFontScale(Number.NaN, 1)).toBe(110);
  });
});

describe("fontScaleOptions", () => {
  it("80%부터 160%까지 10 단위, 기본값 포함", () => {
    const opts = fontScaleOptions();
    expect(opts[0]).toBe(80);
    expect(opts[opts.length - 1]).toBe(160);
    expect(opts).toContain(FONT_SCALE_DEFAULT);
    expect(opts).toHaveLength(9);
  });
});
