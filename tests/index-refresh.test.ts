import { describe, expect, it } from "vitest";
import { planIndexRefresh } from "../src/index-refresh";
import { IndexEntry } from "../src/types";

function entry(link: string, mtime?: number): IndexEntry {
  const e: IndexEntry = {
    abbrev: "요",
    bookName: "요한복음",
    sortKey: 0,
    chapter: 3,
    verse: 16,
    linkTarget: link,
    path: `신약/04.요한복음/${link}.md`,
    texts: { 새번역: `${link} 본문` },
  };
  if (mtime !== undefined) e.mtime = mtime;
  return e;
}
const stamp = (link: string, mtime: number) => ({ path: `신약/04.요한복음/${link}.md`, mtime });

describe("planIndexRefresh — 수정 시각이 든 저장본", () => {
  it("그대로인 절은 저장본을 쓰고 다시 읽지 않는다", () => {
    const cached = [entry("요3_16", 100), entry("요3_17", 200)];
    const plan = planIndexRefresh([stamp("요3_16", 100), stamp("요3_17", 200)], cached, 0);
    expect(plan.toRead).toEqual([]);
    expect(plan.kept).toEqual(cached);
    expect(plan.kept[0]).toBe(cached[0]); // 새로 만들지 않는다
    expect(plan.removed).toBe(0);
    expect(plan.upgraded).toBe(0);
  });

  it("바뀐 절 하나만 다시 읽는다 (노트를 열어 수정 날짜가 바뀐 경우)", () => {
    const cached = [entry("요3_16", 100), entry("요3_17", 200), entry("요3_18", 300)];
    const plan = planIndexRefresh(
      [stamp("요3_16", 100), stamp("요3_17", 999), stamp("요3_18", 300)],
      cached,
      0,
    );
    expect(plan.toRead).toEqual([1]);
    expect(plan.kept[1]).toBeNull();
    expect(plan.kept[0]).toBe(cached[0]);
    expect(plan.kept[2]).toBe(cached[2]);
    expect(plan.removed).toBe(0);
  });

  it("수정 시각이 앞당겨져도(동기화로 옛 판이 들어옴) 다르면 다시 읽는다", () => {
    const plan = planIndexRefresh([stamp("요3_16", 50)], [entry("요3_16", 100)], 0);
    expect(plan.toRead).toEqual([0]);
  });

  it("새로 생긴 절은 읽고, 사라진 절은 센다", () => {
    const cached = [entry("요3_16", 100), entry("요3_17", 200)];
    const plan = planIndexRefresh([stamp("요3_16", 100), stamp("요3_18", 300)], cached, 0);
    expect(plan.toRead).toEqual([1]);
    expect(plan.removed).toBe(1);
  });

  it("결과는 지금 볼트의 순서를 따른다", () => {
    const cached = [entry("요3_17", 200), entry("요3_16", 100)];
    const plan = planIndexRefresh([stamp("요3_16", 100), stamp("요3_17", 200)], cached, 0);
    expect(plan.kept.map((e) => e?.linkTarget)).toEqual(["요3_16", "요3_17"]);
  });
});

describe("planIndexRefresh — 옛 저장본(항목에 수정 시각 없음)", () => {
  it("저장본을 만든 뒤 고쳐진 노트만 다시 읽고, 나머지는 수정 시각을 채워 쓴다", () => {
    const cached = [entry("요3_16"), entry("요3_17"), entry("요3_18")];
    const plan = planIndexRefresh(
      [stamp("요3_16", 100), stamp("요3_17", 500), stamp("요3_18", 300)],
      cached,
      300, // 저장본을 만들 때 가장 늦은 수정 시각
    );
    expect(plan.toRead).toEqual([1]);
    expect(plan.upgraded).toBe(2);
    expect(plan.kept[0]).toEqual({ ...cached[0], mtime: 100 });
    expect(plan.kept[2]).toEqual({ ...cached[2], mtime: 300 });
    expect(cached[0].mtime).toBeUndefined(); // 저장본 항목은 바꾸지 않는다
  });
});

describe("planIndexRefresh — 빈 저장본 · 이상한 항목", () => {
  it("저장본이 비었으면 전부 읽는다", () => {
    const plan = planIndexRefresh([stamp("요3_16", 1), stamp("요3_17", 2)], [], 0);
    expect(plan.toRead).toEqual([0, 1]);
    expect(plan.removed).toBe(0);
  });
  it("경로 없는 항목은 건너뛴다(오류 없음)", () => {
    const broken = [null, { texts: {} }] as unknown as IndexEntry[];
    const plan = planIndexRefresh([stamp("요3_16", 1)], broken, 0);
    expect(plan.toRead).toEqual([0]);
  });
});
