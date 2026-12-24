import { App, Editor, MarkdownView, Notice } from "obsidian";
import { padBlock } from "./insert-pad";

/**
 * 커서 위치에 블록을 삽입하고 커서를 블록 끝으로 옮긴다.
 * editor가 없으면(리본 등) 활성 마크다운 뷰로 폴백.
 * a4p-readwise-search citation.ts의 insertBlock 패턴 이식.
 * 콜아웃이 위·아래 글과 붙어 한 덩어리가 되지 않게 필요한 빈 줄은 padBlock이 더한다.
 */
export function insertBlock(app: App, block: string, editor?: Editor): boolean {
  const ed = editor ?? app.workspace.getActiveViewOfType(MarkdownView)?.editor;
  if (!ed) {
    new Notice("구절을 삽입할 노트를 먼저 열어주세요.");
    return false;
  }
  const cursor = ed.getCursor();
  const line = ed.getLine(cursor.line);
  const inserted = padBlock(
    block,
    {
      before: line.slice(0, cursor.ch),
      after: line.slice(cursor.ch),
      prevLine: cursor.line > 0 ? ed.getLine(cursor.line - 1) : undefined,
    },
    true,
  );
  ed.replaceRange(inserted, cursor);
  const endOffset = ed.posToOffset(cursor) + inserted.length;
  ed.setCursor(ed.offsetToPos(endOffset));
  return true;
}
