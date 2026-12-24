import { describe, expect, it } from "vitest";
import { fakeVault, sleep } from "./helpers/fake-vault";

const JOHN = "성경/신약/04.요한복음";
const text = (e: { texts: Record<string, string | undefined> }) => e.texts["새번역"];
/** 파일 이벤트는 잠깐 모았다가 반영된다 */
const settle = () => sleep(320);

describe("VerseIndex — 만들기", () => {
  it("정경 순으로 모은다", async () => {
    const v = fakeVault();
    v.file(`${JOHN}/요3_17.md`, "둘째");
    v.file(`${JOHN}/요3_16.md`, "첫째");
    v.file("성경/구약/01.창세기/창1_1.md", "처음");
    expect(await v.index.ensureBuilt()).toBeNull();
    expect(v.index.entries.map((e) => e.linkTarget)).toEqual(["창1_1", "요3_16", "요3_17"]);
  });

  it("노트 하나를 못 읽어도 나머지로 만든다 (그 절만 빠짐 · 캐시는 저장하지 않음)", async () => {
    const v = fakeVault();
    v.file(`${JOHN}/요3_16.md`, "첫째");
    const bad = v.file(`${JOHN}/요3_17.md`, "둘째");
    v.ctl.fail.add(bad.path);
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(await v.index.ensureBuilt()).toBeNull();
    } finally {
      console.warn = warn;
    }
    expect(v.index.status).toBe("ready");
    expect(v.index.entries.map((e) => e.linkTarget)).toEqual(["요3_16"]);
  });

  it("만드는 도중에 성경 폴더를 바꾸면 새 폴더로 다시 만든다", async () => {
    const v = fakeVault();
    v.file(`${JOHN}/요3_16.md`, "옛 폴더");
    v.file("새성경/신약/04.요한복음/요3_16.md", "새 폴더");
    let open!: () => void;
    v.ctl.gate = new Promise<void>((resolve) => (open = resolve));
    const building = v.index.ensureBuilt();
    await sleep(5);
    v.settings.ntPath = "새성경/신약";
    v.data.invalidate();
    v.index.invalidate();
    open();
    v.ctl.gate = null;
    expect(await building).toBeNull();
    expect(v.index.status).toBe("ready");
    expect(v.index.entries.map(text)).toEqual(["새 폴더"]);
  });

  it("만드는 동안 고치거나 새로 생긴 절도 반영한다", async () => {
    const v = fakeVault();
    const f = v.file(`${JOHN}/요3_16.md`, "고치기 전");
    let open!: () => void;
    v.ctl.gate = new Promise<void>((resolve) => (open = resolve));
    const building = v.index.ensureBuilt();
    await sleep(5);
    v.index.handleFileEvent(f, "modify");
    const added = v.file(`${JOHN}/요3_17.md`, "새 절");
    v.data.handleVaultChange(added.path);
    v.index.handleFileEvent(added, "create");
    open();
    v.ctl.gate = null;
    v.write(f, "고친 뒤");
    await building;
    await settle();
    expect(v.index.entries.map((e) => `${e.linkTarget}:${text(e)}`)).toEqual([
      "요3_16:고친 뒤",
      "요3_17:새 절",
    ]);
  });
});

describe("VerseIndex — 파일 이벤트", () => {
  it("고친 절은 제자리에서 바뀐다", async () => {
    const v = fakeVault();
    const f = v.file(`${JOHN}/요3_16.md`, "처음");
    await v.index.ensureBuilt();
    const before = v.index.entries[0];
    v.write(f, "고침");
    v.index.handleFileEvent(f, "modify");
    await settle();
    expect(v.index.entries).toHaveLength(1);
    expect(text(v.index.entries[0])).toBe("고침");
    expect(v.index.entries[0]).toBe(before); // 검색 결과가 들고 있는 항목도 새 본문
  });

  it("새 절은 정경 순 자리에 들어간다", async () => {
    const v = fakeVault();
    v.file(`${JOHN}/요3_16.md`, "a");
    v.file(`${JOHN}/요3_18.md`, "c");
    await v.index.ensureBuilt();
    const added = v.file(`${JOHN}/요3_17.md`, "b");
    v.data.handleVaultChange(added.path);
    v.index.handleFileEvent(added, "create");
    await settle();
    expect(v.index.entries.map((e) => e.linkTarget)).toEqual(["요3_16", "요3_17", "요3_18"]);
  });

  it("지운 절은 빠진다", async () => {
    const v = fakeVault();
    v.file(`${JOHN}/요3_16.md`, "a");
    const gone = v.file(`${JOHN}/요3_17.md`, "b");
    await v.index.ensureBuilt();
    v.remove(gone.path);
    v.data.handleVaultChange(gone.path);
    v.index.handleFileEvent(gone, "delete");
    expect(v.index.entries.map((e) => e.linkTarget)).toEqual(["요3_16"]);
  });

  it("중복 사본 · 책 폴더 밖의 같은 이름 파일을 고쳐도 같은 절이 늘지 않는다", async () => {
    const v = fakeVault();
    v.file(`${JOHN}/요3_16.md`, "정본");
    const dup = v.file(`${JOHN}/04.요한복음/요3_16.md`, "중복");
    const stray = v.file("성경/신약/보관/요3_16.md", "보관");
    await v.index.ensureBuilt();
    expect(v.index.entries).toHaveLength(1);
    v.index.handleFileEvent(dup, "modify");
    v.index.handleFileEvent(stray, "modify");
    await settle();
    expect(v.index.entries.map((e) => `${e.path}:${text(e)}`)).toEqual([`${JOHN}/요3_16.md:정본`]);
  });

  it("만들자마자 지운 파일은 남지 않는다", async () => {
    const v = fakeVault();
    v.file(`${JOHN}/요3_16.md`, "a");
    await v.index.ensureBuilt();
    const temp = v.file(`${JOHN}/요3_17.md`, "잠깐");
    v.data.handleVaultChange(temp.path);
    v.index.handleFileEvent(temp, "create");
    v.remove(temp.path);
    v.data.handleVaultChange(temp.path);
    v.index.handleFileEvent(temp, "delete");
    await settle();
    expect(v.index.entries.map((e) => e.linkTarget)).toEqual(["요3_16"]);
  });

  it("성경 폴더 밖 노트의 이벤트는 무시한다", async () => {
    const v = fakeVault();
    v.file(`${JOHN}/요3_16.md`, "a");
    await v.index.ensureBuilt();
    const other = v.file("300. Sermons/요3_16.md", "설교");
    v.index.handleFileEvent(other, "modify");
    await settle();
    expect(v.index.entries).toHaveLength(1);
  });

  it("한꺼번에 수천 개가 바뀌어도 금방 끝난다", async () => {
    const v = fakeVault();
    const files = [];
    for (let c = 1; c <= 150; c++) {
      for (let n = 1; n <= 40; n++) files.push(v.file(`성경/구약/19.시편/시${c}_${n}.md`, "t"));
    }
    await v.index.ensureBuilt();
    const start = performance.now();
    for (const f of files) v.index.handleFileEvent(f, "modify");
    await settle();
    await sleep(50);
    expect(v.index.entries).toHaveLength(6000);
    expect(performance.now() - start).toBeLessThan(1500);
  });
});

describe("BibleData — 빠진 노트 · 다시 넣은 폴더", () => {
  const ref = { abbrev: "요", bookName: "요한복음", chapter: 3, verseStart: 16, verseEnd: 16 };

  it("그 절 노트만 없으면 0절이 아니라 「노트가 없습니다」", async () => {
    const v = fakeVault();
    v.file(`${JOHN}/요3_17.md`, "a");
    const out = await v.data.loadVerses(ref);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toContain("요한복음 3:16 구절 노트가 볼트에 없습니다");
  });

  it("가운데 장만 없으면 「N장까지 있습니다」가 아니라 그 장의 노트가 없다고 알린다", async () => {
    const v = fakeVault();
    v.file(`${JOHN}/요3_16.md`, "a");
    v.file(`${JOHN}/요21_1.md`, "a");
    const missing = await v.data.loadVerses({ abbrev: "요", bookName: "요한복음", chapter: 5 });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reason).toContain("요한복음 5장의 구절 노트가 볼트에 없습니다");
    const beyond = await v.data.loadVerses({ abbrev: "요", bookName: "요한복음", chapter: 30 });
    if (!beyond.ok) expect(beyond.reason).toBe("요한복음은(는) 21장까지 있습니다.");
  });

  it("책 폴더를 지웠다 다시 넣어도 저절로 돌아온다", async () => {
    const v = fakeVault();
    v.file(`${JOHN}/요3_16.md`, "처음");
    v.file("성경/신약/01.마태복음/마1_1.md", "마");
    expect((await v.data.loadVerses(ref)).ok).toBe(true);
    v.remove(JOHN);
    v.data.handleVaultChange(JOHN, true);
    expect((await v.data.loadVerses(ref)).ok).toBe(false);
    v.file(`${JOHN}/요3_16.md`, "다시");
    v.data.handleVaultChange(JOHN, true);
    const out = await v.data.loadVerses(ref);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.result.verses[0].texts["새번역"]).toBe("다시");
  });

  it("폴더 이벤트를 놓쳐도 옛 폴더를 붙들지 않는다", async () => {
    const v = fakeVault();
    v.file(`${JOHN}/요3_16.md`, "처음");
    expect((await v.data.loadVerses(ref)).ok).toBe(true);
    v.remove(JOHN);
    const again = v.file(`${JOHN}/요3_16.md`, "다시");
    v.data.handleVaultChange(again.path); // 파일 이벤트만 왔다
    const out = await v.data.loadVerses(ref);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.result.verses[0].texts["새번역"]).toBe("다시");
  });
});
