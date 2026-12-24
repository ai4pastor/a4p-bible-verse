/**
 * 삽입할 블록 앞뒤에 필요한 줄바꿈 — obsidian 미의존 순수 모듈.
 *
 * 콜아웃(`> [!quote] …`)은 위·아래에 빈 줄이 없으면 이웃 글과 한 덩어리가 된다:
 *  - 바로 위 줄이 `>`로 시작하면(방금 넣은 콜아웃) 새 콜아웃이 그 안의 글자가 된다
 *  - 블록 바로 아래 줄에 글이 이어지면 그 글이 콜아웃 안으로 빨려 든다(느슨한 이어 쓰기)
 * 연속 삽입(Cmd+Enter)·글 중간 삽입에서 생기던 문제라, 그때만 빈 줄을 더한다.
 */
export interface InsertContext {
  /** 삽입 자리 앞, 같은 줄의 글 (줄 맨 앞이면 "") */
  before: string;
  /** 삽입 자리 뒤, 같은 줄의 글 (줄 끝이면 "") */
  after: string;
  /** 바로 윗줄 (첫 줄이면 undefined) */
  prevLine?: string;
}

/**
 * alwaysBreak: 줄 가운데(들여쓰기만 있어도)면 항상 새 줄에서 시작 — 성경 구절 창의 삽입(예전부터의 동작).
 * 꺼져 있으면(`;;` 자동완성) 콜아웃이 글 뒤에 올 때만 새 줄 — 일반 텍스트 형식은 친 자리에 그대로 들어간다.
 */
export function padBlock(block: string, ctx: InsertContext, alwaysBreak = false): string {
  if (!block) return block;
  const callout = block.startsWith(">");
  const midLine = ctx.before.trim().length > 0;
  let lead = "";
  if (ctx.before.length > 0 && (alwaysBreak || (callout && midLine))) lead = "\n";
  const above = midLine ? ctx.before : (ctx.prevLine ?? "");
  if (callout && /^\s*>/.test(above)) lead += "\n";
  const trail = callout && ctx.after.trim().length > 0 ? "\n" : "";
  return `${lead}${block}${trail}`;
}
