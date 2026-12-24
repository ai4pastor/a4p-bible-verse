import { describe, expect, it } from "vitest";
import { padBlock } from "../src/insert-pad";

const CALLOUT = "> [!quote] [[요3_16|요한복음 3:16]] (새번역)\n> 본문\n";
const TEXT = "[[요3_16|요한복음 3:16]] (새번역)\n본문\n";

describe("padBlock — 삽입 블록 앞뒤 줄바꿈", () => {
  it("빈 줄 맨 앞에서는 그대로", () => {
    expect(padBlock(CALLOUT, { before: "", after: "", prevLine: "" })).toBe(CALLOUT);
    expect(padBlock(CALLOUT, { before: "", after: "" })).toBe(CALLOUT);
    expect(padBlock(CALLOUT, { before: "", after: "", prevLine: "앞 문단" })).toBe(CALLOUT);
  });
  it("글이 있는 줄 끝에서는 새 줄에서 시작", () => {
    expect(padBlock(CALLOUT, { before: "앞 글", after: "" })).toBe(`\n${CALLOUT}`);
    expect(padBlock(TEXT, { before: "앞 글", after: "" }, true)).toBe(`\n${TEXT}`);
  });
  it("바로 위가 콜아웃이면 빈 줄을 둔다 — 연속 삽입이 한 콜아웃으로 합쳐지지 않게", () => {
    expect(padBlock(CALLOUT, { before: "", after: "", prevLine: "> 앞 콜아웃 본문" })).toBe(
      `\n${CALLOUT}`,
    );
    // 콜아웃 줄 끝에 커서
    expect(padBlock(CALLOUT, { before: "> 앞 콜아웃 본문", after: "" })).toBe(`\n\n${CALLOUT}`);
  });
  it("뒤에 글이 이어지면 빈 줄을 둔다 — 뒷글이 콜아웃 안으로 들어가지 않게", () => {
    expect(padBlock(CALLOUT, { before: "", after: "뒤 문단" })).toBe(`${CALLOUT}\n`);
    expect(padBlock(CALLOUT, { before: "앞 ", after: "뒤" })).toBe(`\n${CALLOUT}\n`);
  });
  it("자동완성: 일반 텍스트 형식은 친 자리에 그대로 (목록 항목 안 등)", () => {
    expect(padBlock(TEXT, { before: "- ", after: "" })).toBe(TEXT);
    expect(padBlock(TEXT, { before: "", after: "", prevLine: "> 콜아웃" })).toBe(TEXT);
    expect(padBlock(TEXT, { before: "", after: "뒤 문단" })).toBe(TEXT);
  });
  it("자동완성: 들여쓰기만 있는 줄의 콜아웃은 그 자리에", () => {
    expect(padBlock(CALLOUT, { before: "  ", after: "" })).toBe(CALLOUT);
  });
  it("창에서 삽입(alwaysBreak): 줄 가운데면 형식에 상관없이 새 줄에서", () => {
    expect(padBlock(TEXT, { before: "  ", after: "" }, true)).toBe(`\n${TEXT}`);
    expect(padBlock(CALLOUT, { before: "  ", after: "" }, true)).toBe(`\n${CALLOUT}`);
    expect(padBlock(TEXT, { before: "", after: "" }, true)).toBe(TEXT);
  });
  it("빈 블록은 그대로", () => {
    expect(padBlock("", { before: "앞", after: "뒤" })).toBe("");
  });
});
