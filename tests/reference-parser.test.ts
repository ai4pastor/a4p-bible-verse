import { describe, expect, it } from "vitest";
import {
  formatReference,
  parseBookOnly,
  parseLinkTarget,
  parseReference,
  parseReferenceList,
  normalizeRefInput,
  formatReferenceList,
  MAX_LIST_REFS,
} from "../src/reference-parser";

function ok(input: string) {
  const r = parseReference(input);
  if (!r.ok) throw new Error(`파싱 실패: "${input}" → ${r.reason}`);
  return r.ref;
}

function fail(input: string) {
  const r = parseReference(input);
  expect(r.ok, `"${input}"는 실패해야 함`).toBe(false);
  return r.ok ? "" : r.reason;
}

describe("단일 절", () => {
  it("요3:16", () => {
    expect(ok("요3:16")).toMatchObject({
      abbrev: "요",
      bookName: "요한복음",
      chapter: 3,
      verseStart: 16,
      verseEnd: 16,
    });
  });
  it("요3_16 (파일명 형식)", () => {
    expect(ok("요3_16")).toMatchObject({ abbrev: "요", chapter: 3, verseStart: 16 });
  });
  it("요3장16절", () => {
    expect(ok("요3장16절")).toMatchObject({ chapter: 3, verseStart: 16 });
  });
  it("요한복음 3장 16절", () => {
    expect(ok("요한복음 3장 16절")).toMatchObject({ abbrev: "요", chapter: 3, verseStart: 16 });
  });
  it("요 3:16 (책과 장 사이 공백)", () => {
    expect(ok("요 3:16")).toMatchObject({ abbrev: "요", chapter: 3, verseStart: 16 });
  });
  it("시23:1", () => {
    expect(ok("시23:1")).toMatchObject({ abbrev: "시", bookName: "시편", chapter: 23, verseStart: 1 });
  });
  it("시편 23편 1절", () => {
    expect(ok("시편 23편 1절")).toMatchObject({ abbrev: "시", chapter: 23, verseStart: 1 });
  });
  it("고전13:4", () => {
    expect(ok("고전13:4")).toMatchObject({ abbrev: "고전", bookName: "고린도전서", chapter: 13, verseStart: 4 });
  });
  it("앞뒤 공백 허용", () => {
    expect(ok("  요3:16  ")).toMatchObject({ chapter: 3, verseStart: 16 });
  });
});

describe("절 범위", () => {
  it("요3:16-20", () => {
    expect(ok("요3:16-20")).toMatchObject({ verseStart: 16, verseEnd: 20 });
  });
  it("요3:16~20 (물결)", () => {
    expect(ok("요3:16~20")).toMatchObject({ verseStart: 16, verseEnd: 20 });
  });
  it("요3:16–20 (en dash)", () => {
    expect(ok("요3:16–20")).toMatchObject({ verseStart: 16, verseEnd: 20 });
  });
  it("요한복음 3장 16-20절", () => {
    expect(ok("요한복음 3장 16-20절")).toMatchObject({ chapter: 3, verseStart: 16, verseEnd: 20 });
  });
  it("요3_16-20", () => {
    expect(ok("요3_16-20")).toMatchObject({ verseStart: 16, verseEnd: 20 });
  });
});

describe("장 전체", () => {
  it("요3", () => {
    const ref = ok("요3");
    expect(ref).toMatchObject({ abbrev: "요", chapter: 3 });
    expect(ref.verseStart).toBeUndefined();
  });
  it("요3장", () => {
    expect(ok("요3장").verseStart).toBeUndefined();
  });
  it("시23편", () => {
    expect(ok("시23편")).toMatchObject({ abbrev: "시", chapter: 23 });
    expect(ok("시23편").verseStart).toBeUndefined();
  });
  it("요한복음 3장", () => {
    expect(ok("요한복음 3장").verseStart).toBeUndefined();
  });
});

describe("책 약자 최장 일치 (충돌 케이스)", () => {
  it("요일4:9 → 요한1서 (요+일로 쪼개지지 않음)", () => {
    expect(ok("요일4:9")).toMatchObject({ abbrev: "요일", bookName: "요한1서", chapter: 4, verseStart: 9 });
  });
  it("요이1:3 → 요한2서", () => {
    expect(ok("요이1:3")).toMatchObject({ abbrev: "요이" });
  });
  it("요삼1:2 → 요한3서", () => {
    expect(ok("요삼1:2")).toMatchObject({ abbrev: "요삼" });
  });
  it("요나3:1 → 요나 (욘)", () => {
    expect(ok("요나3:1")).toMatchObject({ abbrev: "욘", bookName: "요나" });
  });
  it("욘3:1 → 요나", () => {
    expect(ok("욘3:1")).toMatchObject({ abbrev: "욘" });
  });
  it("사사기2:1 → 사사기 (이사야 아님)", () => {
    expect(ok("사사기2:1")).toMatchObject({ abbrev: "삿", bookName: "사사기" });
  });
  it("사1:1 → 이사야", () => {
    expect(ok("사1:1")).toMatchObject({ abbrev: "사", bookName: "이사야" });
  });
  it("삼상17:45 → 사무엘상", () => {
    expect(ok("삼상17:45")).toMatchObject({ abbrev: "삼상" });
  });
  it("살전5:16 → 데살로니가전서", () => {
    expect(ok("살전5:16")).toMatchObject({ abbrev: "살전" });
  });
  it("아가1:2 → 아가", () => {
    expect(ok("아가1:2")).toMatchObject({ abbrev: "아", bookName: "아가" });
  });
  it("계시록1:1 → 요한계시록 (별칭)", () => {
    expect(ok("계시록1:1")).toMatchObject({ abbrev: "계", bookName: "요한계시록" });
  });
  it("요한일서4:9 → 요한1서 (별칭)", () => {
    expect(ok("요한일서4:9")).toMatchObject({ abbrev: "요일" });
  });
});

describe("오류 처리", () => {
  it("빈 입력", () => {
    fail("");
  });
  it("모르는 책 이름", () => {
    expect(fail("욮3:16")).toContain("책 이름");
  });
  it("장·절 없음", () => {
    expect(fail("요한복음")).toContain("장·절");
  });
  it("끝 장 < 시작 장", () => {
    expect(fail("요4:1-3:36")).toContain("끝 장이 시작 장보다");
  });
  it("끝 절 < 시작 절", () => {
    expect(fail("요3:20-16")).toContain("앞설 수 없습니다");
  });
  it("절 시작 없이 범위", () => {
    fail("요3-4");
  });
  it("0절", () => {
    fail("요3:0");
  });
});

describe("장 경계 범위", () => {
  it("요3:36-4:2", () => {
    expect(ok("요3:36-4:2")).toMatchObject({
      abbrev: "요",
      chapter: 3,
      verseStart: 36,
      chapterEnd: 4,
      verseEnd: 2,
    });
  });
  it("요한복음 3장 36절-4장 2절", () => {
    expect(ok("요한복음 3장 36절-4장 2절")).toMatchObject({
      chapter: 3,
      verseStart: 36,
      chapterEnd: 4,
      verseEnd: 2,
    });
  });
  it("같은 장이면 일반 범위로 정규화 (chapterEnd 없음)", () => {
    const ref = ok("요3:16-3:20");
    expect(ref).toMatchObject({ chapter: 3, verseStart: 16, verseEnd: 20 });
    expect(ref.chapterEnd).toBeUndefined();
  });
  it("같은 장 역순은 오류", () => {
    expect(fail("요3:20-3:16")).toContain("끝 절이 시작 절보다");
  });
});

describe("parseLinkTarget — 구절 노트 파일명 파싱", () => {
  it("롬5_8 → 로마서 5:8", () => {
    expect(parseLinkTarget("롬5_8")).toMatchObject({
      abbrev: "롬",
      bookName: "로마서",
      chapter: 5,
      verseStart: 8,
      verseEnd: 8,
    });
  });
  it("요일4_9 → 요한1서 (두 글자 약자)", () => {
    expect(parseLinkTarget("요일4_9")).toMatchObject({ abbrev: "요일", chapter: 4, verseStart: 9 });
  });
  it("파일명 형식이 아니면 null", () => {
    expect(parseLinkTarget("요3:16")).toBeNull();
    expect(parseLinkTarget("🔖창조")).toBeNull();
    expect(parseLinkTarget("설교노트")).toBeNull();
  });
  it("없는 약자면 null", () => {
    expect(parseLinkTarget("욮3_16")).toBeNull();
  });
});

describe("formatReference", () => {
  it("단일 절", () => {
    expect(formatReference(ok("요3:16"))).toBe("요한복음 3:16");
  });
  it("범위", () => {
    expect(formatReference(ok("요3:16-20"))).toBe("요한복음 3:16-20");
  });
  it("장 전체 — 일반 책", () => {
    expect(formatReference(ok("요3장"))).toBe("요한복음 3장");
  });
  it("장 전체 — 시편은 편", () => {
    expect(formatReference(ok("시23편"))).toBe("시편 23편");
  });
  it("장 경계 범위", () => {
    expect(formatReference(ok("요3:36-4:2"))).toBe("요한복음 3:36-4:2");
  });
});

describe("실패 kind — 키워드 폴백 판별", () => {
  function failKind(input: string) {
    const r = parseReference(input);
    expect(r.ok, `"${input}"는 실패해야 함`).toBe(false);
    return r.ok ? "" : r.kind;
  }

  it("책 이름 미인식 → unrecognized (키워드 폴백)", () => {
    expect(failKind("은혜")).toBe("unrecognized");
    expect(failKind("love")).toBe("unrecognized");
  });
  it("단일 글자 약자 + 일반 단어 → unrecognized (사랑 = 사+랑)", () => {
    expect(failKind("사랑")).toBe("unrecognized");
    expect(failKind("마음")).toBe("unrecognized");
    expect(failKind("시험")).toBe("unrecognized");
  });
  it("다중 토큰 키워드 → unrecognized", () => {
    expect(failKind("사랑 은혜")).toBe("unrecognized");
  });
  it("책만 입력 (장·절 없음) → reference (안내 유지)", () => {
    expect(failKind("요")).toBe("reference");
    expect(failKind("요한복음")).toBe("reference");
  });
  it("장·절 형식 오류 → reference (숫자만 남은 경우)", () => {
    expect(failKind("요3:16:20")).toBe("reference");
  });
  it("범위 오류 → reference", () => {
    expect(failKind("요3:20-16")).toBe("reference");
    expect(failKind("요4:2-3:36")).toBe("reference");
  });
  it("빈 입력 → reference", () => {
    expect(failKind("")).toBe("reference");
  });
});

describe("parseBookOnly — 책 이름만 친 입력", () => {
  it("정식 이름 · 약자 · 끝의 공백과 점", () => {
    expect(parseBookOnly("마태복음")?.abbrev).toBe("마");
    expect(parseBookOnly("마")?.name).toBe("마태복음");
    expect(parseBookOnly(" 요한복음 ")?.abbrev).toBe("요");
    expect(parseBookOnly("고전.")?.name).toBe("고린도전서");
    expect(parseBookOnly("시편")?.abbrev).toBe("시");
  });
  it("자모가 풀린(NFD) 입력도 알아본다", () => {
    expect(parseBookOnly("마태복음".normalize("NFD"))?.abbrev).toBe("마");
  });
  it("장 · 절이 붙었거나 다른 글자가 섞이면 책만 친 것이 아니다", () => {
    expect(parseBookOnly("마5")).toBeNull();
    expect(parseBookOnly("마태복음 5장")).toBeNull();
    expect(parseBookOnly("요3:16")).toBeNull();
    expect(parseBookOnly("사랑")).toBeNull();
    expect(parseBookOnly("마태")).toBeNull();
    expect(parseBookOnly("")).toBeNull();
    expect(parseBookOnly("   ")).toBeNull();
  });
  it("요한일서처럼 다른 책 이름으로 시작하는 책도 정확히 가린다", () => {
    expect(parseBookOnly("요일")?.name).toBe("요한1서");
    expect(parseBookOnly("요한1서")?.abbrev).toBe("요일");
    expect(parseBookOnly("요한일서")?.abbrev).toBe("요일"); // 별칭
  });
});

describe("parseReferenceList — 여러 참조 한 번에", () => {
  const labels = (input: string) => {
    const r = parseReferenceList(input);
    if (!r.ok) throw new Error(r.reason);
    return formatReferenceList(r.refs);
  };

  it("나눔 글자가 없으면 parseReference와 같다", () => {
    expect(labels("요3:16")).toBe("요한복음 3:16");
    const fail = parseReferenceList("사랑 은혜");
    expect(fail.ok).toBe(false);
    if (!fail.ok) expect(fail.kind).toBe("unrecognized");
  });
  it("쌍반점 · 쉼표로 여러 참조", () => {
    expect(labels("요3:16; 롬8:28")).toBe("요한복음 3:16 · 로마서 8:28");
    expect(labels("요3:16, 롬8:28-30,시23편")).toBe("요한복음 3:16 · 로마서 8:28-30 · 시편 23편");
    expect(labels("요3:16；롬8:28，엡2:8")).toBe("요한복음 3:16 · 로마서 8:28 · 에베소서 2:8");
  });
  it("같은 장의 떨어진 절 — 숫자만 이으면 앞 참조의 장", () => {
    expect(labels("마5:3,5,7-9")).toBe("마태복음 5:3 · 마태복음 5:5 · 마태복음 5:7-9");
    expect(labels("마태복음 5장 3절, 5절")).toBe("마태복음 5:3 · 마태복음 5:5");
  });
  it("같은 책의 다른 장 — 「장:절」 꼴이면 책만 잇는다", () => {
    expect(labels("마5:3, 6:1")).toBe("마태복음 5:3 · 마태복음 6:1");
    expect(labels("요3:16; 4:1-3; 5장")).toBe("요한복음 3:16 · 요한복음 4:1-3 · 요한복음 5장");
  });
  it("앞이 장 전체였으면 숫자는 장", () => {
    expect(labels("시23, 24")).toBe("시편 23편 · 시편 24편");
    expect(labels("시23편, 24편")).toBe("시편 23편 · 시편 24편");
  });
  it("장 경계 범위 뒤의 숫자는 끝 장의 절", () => {
    expect(labels("요3:36-4:2, 5")).toBe("요한복음 3:36-4:2 · 요한복음 4:5");
  });
  it("끝에 붙은 나눔 글자는 무시 — 치는 중에도 결과가 그대로", () => {
    expect(labels("요3:16,")).toBe("요한복음 3:16");
    expect(labels("요3:16; ")).toBe("요한복음 3:16");
  });
  it("치는 중인 마지막 조각은 pending으로 — 앞의 참조는 살린다", () => {
    const r = parseReferenceList("요3:16, 롬");
    expect(r.ok && r.refs.length).toBe(1);
    expect(r.ok && r.pending).toBe("롬");
    const r2 = parseReferenceList("요3:16, 롬8");
    expect(r2.ok && r2.pending).toBeUndefined();
    expect(r2.ok && formatReferenceList(r2.refs)).toBe("요한복음 3:16 · 로마서 8장");
  });
  it("가운데 조각이 참조가 아니면 오류 (참조로 보고 안내)", () => {
    const r = parseReferenceList("요3:16, 사랑, 롬8:28");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.kind).toBe("reference");
      expect(r.reason).toContain("사랑");
    }
  });
  it("첫 조각이 참조가 아니면 단어 검색으로 (unrecognized)", () => {
    const r = parseReferenceList("믿음, 소망, 사랑");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.kind).toBe("unrecognized");
  });
  it("같은 참조를 두 번 쳐도 한 번만", () => {
    expect(labels("요3:16; 요3:16; 롬8:28")).toBe("요한복음 3:16 · 로마서 8:28");
  });
  it("책 이름 없이 숫자로 시작하는 첫 조각은 잇지 못한다", () => {
    expect(parseReferenceList("3:16, 요3:17").ok).toBe(false);
  });
  it("상한을 넘으면 나눠 입력하라고 안내", () => {
    const many = Array.from({ length: MAX_LIST_REFS + 1 }, (_, i) => `요1:${i + 1}`).join(";");
    const r = parseReferenceList(many);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain(String(MAX_LIST_REFS));
  });
});

describe("parseReference — 입력 보강 (2026-12-24)", () => {
  const label = (input: string) => {
    const r = parseReference(input);
    if (!r.ok) throw new Error(`${input}: ${r.reason}`);
    return formatReference(r.ref);
  };
  const failKind = (input: string) => {
    const r = parseReference(input);
    return r.ok ? "ok" : r.kind;
  };

  it("줄인 책 이름 · 「~서」", () => {
    expect(label("요한 3:16")).toBe("요한복음 3:16");
    expect(label("마태 5:3")).toBe("마태복음 5:3");
    expect(label("로마 8:28")).toBe("로마서 8:28");
    expect(label("이사야서 53:5")).toBe("이사야 53:5");
    expect(label("미가서 6:8")).toBe("미가 6:8");
    expect(label("창세 1:1")).toBe("창세기 1:1");
    expect(label("사도 2:1")).toBe("사도행전 2:1");
  });
  it("띄어 쓴 책 이름", () => {
    expect(label("요한 1서 1:9")).toBe("요한1서 1:9");
    expect(label("요한 일서 1:9")).toBe("요한1서 1:9");
    expect(label("고린도 전서 13:4")).toBe("고린도전서 13:4");
    expect(label("요한 계시록 3:20")).toBe("요한계시록 3:20");
  });
  it("「요한13:4」는 요한복음 13장 (요한1서 3:4가 아니다)", () => {
    expect(label("요한13:4")).toBe("요한복음 13:4");
    expect(label("요한1서 3:4")).toBe("요한1서 3:4");
  });
  it("줄인 이름은 장·절이 이어질 때만 책 — 낱말로만 쓰면 단어 검색", () => {
    expect(failKind("유다")).toBe("unrecognized");
    expect(failKind("요한")).toBe("unrecognized");
    expect(failKind("유다 지파")).toBe("unrecognized");
    expect(failKind("사도 바울")).toBe("unrecognized");
    expect(failKind("로마 군인")).toBe("unrecognized");
    expect(failKind("사랑")).toBe("unrecognized");
  });
  it("영어 책 이름", () => {
    expect(label("John 3:16")).toBe("요한복음 3:16");
    expect(label("Romans 8:28")).toBe("로마서 8:28");
    expect(label("1 John 4:8")).toBe("요한1서 4:8");
    expect(label("1Cor 13:4-7")).toBe("고린도전서 13:4-7");
    expect(label("Ps 23")).toBe("시편 23편");
    expect(label("Gen 1:1")).toBe("창세기 1:1");
    expect(label("Song of Songs 2:1")).toBe("아가 2:1");
    expect(label("Rev 3:20")).toBe("요한계시록 3:20");
  });
  it("영어 낱말은 책으로 읽지 않는다", () => {
    expect(failKind("john")).toBe("unrecognized");
    expect(failKind("marketplace 3")).toBe("unrecognized");
    expect(failKind("example 3")).toBe("unrecognized");
    expect(failKind("God so loved")).toBe("unrecognized");
  });
  it("전각 숫자 · 기호", () => {
    expect(label("요3：16")).toBe("요한복음 3:16");
    expect(label("요３:１６")).toBe("요한복음 3:16");
    expect(label("창1:1～3")).toBe("창세기 1:1-3");
  });
  it("감싼 괄호 · 위키링크 · 끝 문장부호", () => {
    expect(label("(요3:16)")).toBe("요한복음 3:16");
    expect(label("[[요3_16]]")).toBe("요한복음 3:16");
    expect(label("[[요3_16|요한복음 3:16]]")).toBe("요한복음 3:16");
    expect(label("요3:16.")).toBe("요한복음 3:16");
    expect(label("요3:16-")).toBe("요한복음 3:16");
    expect(label("요3:")).toBe("요한복음 3장");
    expect(normalizeRefInput("  「시23편」 ")).toBe("시23편");
  });
  it("말로 쓴 범위 · 「제」 · 반절 표시", () => {
    expect(label("요3장 16절부터 18절까지")).toBe("요한복음 3:16-18");
    expect(label("요3장 16절에서 18절")).toBe("요한복음 3:16-18");
    expect(label("시편 제23편")).toBe("시편 23편");
    expect(label("요한복음 제3장 16절")).toBe("요한복음 3:16");
    expect(label("요3:16상")).toBe("요한복음 3:16");
    expect(label("요3:16a")).toBe("요한복음 3:16");
    expect(label("요3:16 이하")).toBe("요한복음 3:16");
  });
  it("한 장뿐인 책 — 숫자 하나는 절", () => {
    expect(label("유 3")).toBe("유다서 1:3");
    expect(label("몬 6")).toBe("빌레몬서 1:6");
    expect(label("요삼 2-4")).toBe("요한3서 1:2-4");
    expect(label("요한삼서 2절")).toBe("요한3서 1:2");
    expect(label("유 1")).toBe("유다서 1장");
    expect(label("유 1:3")).toBe("유다서 1:3");
    expect(label("옵 21")).toBe("오바댜 1:21");
  });
  it("장 없이 「3절」 — 장을 물어본다", () => {
    const r = parseReference("요3절");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.kind).toBe("reference");
      expect(r.reason).toContain("장을 함께");
    }
  });
  it("자모가 풀린(NFD) 입력", () => {
    expect(label("요3:16".normalize("NFD"))).toBe("요한복음 3:16");
  });
  it("이전부터 되던 것은 그대로", () => {
    expect(label("요일 1:9")).toBe("요한1서 1:9");
    expect(label("시 119:105")).toBe("시편 119:105");
    expect(label("창 1:1-2:3")).toBe("창세기 1:1-2:3");
    expect(label("롬8")).toBe("로마서 8장");
    expect(label("요3:16절")).toBe("요한복음 3:16");
    expect(label("고전13장")).toBe("고린도전서 13장");
  });
});

describe("parseReferenceList — 장 범위 · 가운뎃점 · 낱말 쉼표", () => {
  const labels = (input: string) => {
    const r = parseReferenceList(input);
    if (!r.ok) throw new Error(`${input}: ${r.reason}`);
    return formatReferenceList(r.refs);
  };
  it("장 범위는 장 전체 여럿으로", () => {
    expect(labels("롬8-9")).toBe("로마서 8장 · 로마서 9장");
    expect(labels("롬 8-9장")).toBe("로마서 8장 · 로마서 9장");
    expect(labels("롬8장-9장")).toBe("로마서 8장 · 로마서 9장");
    expect(labels("시 23편~25편")).toBe("시편 23편 · 시편 24편 · 시편 25편");
    expect(labels("시23, 25-26")).toBe("시편 23편 · 시편 25편 · 시편 26편");
  });
  it("한 장뿐인 책의 범위는 절", () => {
    expect(labels("유 3-5")).toBe("유다서 1:3-5");
  });
  it("가운뎃점으로 나눈 절", () => {
    expect(labels("마28:19·20")).toBe("마태복음 28:19 · 마태복음 28:20");
  });
  it("숫자 없는 쉼표 낱말은 단어 검색으로 (책 약자로 시작해도)", () => {
    for (const q of ["나, 너", "말, 행동", "믿음·소망·사랑", "요, 롬"]) {
      const r = parseReferenceList(q);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.kind).toBe("unrecognized");
    }
  });
  it("전각 쉼표 · 쌍점 · 괄호", () => {
    expect(labels("(요3：16， 롬8：28)")).toBe("요한복음 3:16 · 로마서 8:28");
  });
});
