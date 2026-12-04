import { describe, expect, it } from "vitest";
import { RECENT_MAX, addRecent, recentKey, sanitizeRecents } from "../src/recent";

describe("recentKey", () => {
  it("NFC · 공백 · 대소문자를 무시한다", () => {
    expect(recentKey("  요3:16 ")).toBe("요3:16");
    expect(recentKey("사랑   은혜")).toBe("사랑 은혜");
    expect(recentKey("요3:16".normalize("NFD"))).toBe("요3:16");
    expect(recentKey("Love")).toBe("love");
  });
});

describe("addRecent", () => {
  it("맨 앞에 더하고 원래 배열은 바꾸지 않는다", () => {
    const list = [{ query: "시23편", label: "시편 23편" }];
    const next = addRecent(list, { query: "요3:16", label: "요한복음 3:16" });
    expect(next.map((r) => r.query)).toEqual(["요3:16", "시23편"]);
    expect(list).toHaveLength(1);
  });
  it("같은 검색은 하나만 — 맨 앞으로 옮긴다", () => {
    let list = addRecent([], { query: "요3:16", label: "요한복음 3:16" });
    list = addRecent(list, { query: "시23편", label: "시편 23편" });
    list = addRecent(list, { query: " 요3:16 ", label: "요한복음 3:16" });
    expect(list.map((r) => r.query)).toEqual(["요3:16", "시23편"]);
  });
  it("상한을 넘으면 오래된 것부터 뺀다", () => {
    let list: ReturnType<typeof addRecent> = [];
    for (let i = 1; i <= RECENT_MAX + 3; i++) list = addRecent(list, { query: `요${i}:1`, label: `요한복음 ${i}:1` });
    expect(list).toHaveLength(RECENT_MAX);
    expect(list[0].query).toBe(`요${RECENT_MAX + 3}:1`);
  });
  it("빈 검색은 더하지 않고, 이름이 비면 검색어를 이름으로", () => {
    expect(addRecent([], { query: "   ", label: "x" })).toEqual([]);
    expect(addRecent([], { query: "사랑 은혜", label: " ", keyword: true })).toEqual([
      { query: "사랑 은혜", label: "사랑 은혜", keyword: true },
    ]);
  });
});

describe("sanitizeRecents", () => {
  it("배열이 아니면 빈 목록", () => {
    expect(sanitizeRecents(null)).toEqual([]);
    expect(sanitizeRecents("요3:16")).toEqual([]);
  });
  it("모양이 다른 항목은 버리고 순서를 지킨다", () => {
    const raw = [
      { query: "요3:16", label: "요한복음 3:16" },
      null,
      { label: "검색어 없음" },
      { query: "사랑", label: 3, keyword: true },
      { query: "요3:16", label: "겹침" },
    ];
    expect(sanitizeRecents(raw)).toEqual([
      { query: "요3:16", label: "요한복음 3:16" },
      { query: "사랑", label: "사랑", keyword: true },
    ]);
  });
});
