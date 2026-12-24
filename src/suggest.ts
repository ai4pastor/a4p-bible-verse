import {
  Editor,
  EditorPosition,
  EditorSuggest,
  EditorSuggestContext,
  EditorSuggestTriggerInfo,
  Notice,
  TFile,
} from "obsidian";
import { RefSegment, formatSegments } from "./formatter";
import { padBlock } from "./insert-pad";
import type BibleVersePlugin from "./main";
import { formatReference, formatReferenceList, parseReferenceList } from "./reference-parser";
import { BibleReference, Version } from "./types";
import { versionNames } from "./versions";

interface VerseSuggestion {
  version: Version;
  /** 병렬 삽입 시 두 번째 역본 */
  secondary?: Version;
  label: string;
}

/** 트리거 뒤 참조 문자열의 최대 길이 — 이보다 길면 자동완성 의도가 아니라고 본다 (여러 참조 「요3:16, 롬8:28」 포함) */
const MAX_QUERY_LEN = 60;

/**
 * 에디터 자동완성.
 * - 일반 트리거(";;요3:16"): 설정에 등록된 역본을 제안 → 선택 역본으로 삽입
 * - 병렬 트리거(";;;요3:16"): 설정에 등록된 역본 쌍이 절마다 교차로 함께 삽입
 * - 여러 참조(";;요3:16, 롬8:28" · ";;마5:3,5,7")도 한 번에 — 참조마다 블록 하나
 * 두 트리거가 겹치면(";;;"는 ";;"를 포함) 더 뒤에서 끝나는·더 긴 쪽이 이긴다.
 */
export class BibleVerseSuggest extends EditorSuggest<VerseSuggestion> {
  private plugin: BibleVersePlugin;
  private refs: BibleReference[] = [];
  private parallel = false;

  constructor(plugin: BibleVersePlugin) {
    super(plugin.app);
    this.plugin = plugin;
  }

  onTrigger(
    cursor: EditorPosition,
    editor: Editor,
    _file: TFile | null,
  ): EditorSuggestTriggerInfo | null {
    if (!this.plugin.settings.enableSuggest) return null;
    const line = editor.getLine(cursor.line).slice(0, cursor.ch);

    const { suggestTrigger, parallelTrigger } = this.plugin.settings;
    const candidates: Array<{ trigger: string; parallel: boolean }> = [];
    if (parallelTrigger) candidates.push({ trigger: parallelTrigger, parallel: true });
    if (suggestTrigger) candidates.push({ trigger: suggestTrigger, parallel: false });

    let best: { idx: number; trigger: string; parallel: boolean } | null = null;
    for (const c of candidates) {
      const idx = line.lastIndexOf(c.trigger);
      if (idx === -1) continue;
      const end = idx + c.trigger.length;
      const bestEnd = best ? best.idx + best.trigger.length : -1;
      if (
        !best ||
        end > bestEnd ||
        (end === bestEnd && c.trigger.length > best.trigger.length)
      ) {
        best = { idx, trigger: c.trigger, parallel: c.parallel };
      }
    }
    if (!best) return null;

    const query = line.slice(best.idx + best.trigger.length);
    if (!query.trim() || query.length > MAX_QUERY_LEN) return null;

    // 치는 중인 조각(「요3:16, 롬」)이 남아 있으면 아직 띄우지 않는다 — 다 친 참조만 삽입되게
    const parsed = parseReferenceList(query);
    if (!parsed.ok || parsed.pending) return null;

    this.refs = parsed.refs;
    this.parallel = best.parallel;
    return {
      start: { line: cursor.line, ch: best.idx },
      end: cursor,
      query,
    };
  }

  getSuggestions(_context: EditorSuggestContext): VerseSuggestion[] {
    if (this.refs.length === 0) return [];
    const label = formatReferenceList(this.refs);

    if (this.parallel) {
      const [primary, secondary] = this.plugin.settings.parallelVersions;
      // 등록 역본이 1개뿐이면 병렬 쌍이 같은 값 — 단일 삽입으로 강등
      if (primary === secondary) return [{ version: primary, label: `${label} (${primary})` }];
      return [{ version: primary, secondary, label: `${label} (${primary} · ${secondary})` }];
    }

    const def = this.plugin.settings.defaultVersion;
    const names = versionNames(this.plugin.settings.versions);
    const ordered = [def, ...names.filter((v) => v !== def)];
    return ordered.map((version) => ({ version, label: `${label} (${version})` }));
  }

  renderSuggestion(suggestion: VerseSuggestion, el: HTMLElement): void {
    el.setText(suggestion.label);
  }

  async selectSuggestion(suggestion: VerseSuggestion): Promise<void> {
    const ctx = this.context;
    const refs = this.refs;
    if (!ctx || refs.length === 0) return;

    const strip = this.plugin.settings.stripAnnotations;
    const outcomes = await Promise.all(refs.map((ref) => this.plugin.bibleData.loadVerses(ref, strip)));
    const segments: RefSegment[] = [];
    const problems: string[] = [];
    outcomes.forEach((outcome, i) => {
      const ref = refs[i];
      if (!outcome.ok) {
        problems.push(refs.length > 1 ? `${formatReference(ref)}: ${outcome.reason}` : outcome.reason);
        return;
      }
      const verses = outcome.result.verses.filter((v) => v.texts[suggestion.version]);
      if (verses.length === 0) {
        problems.push(
          refs.length > 1
            ? `${formatReference(ref)}: ${suggestion.version} 본문이 없습니다.`
            : `${suggestion.version} 본문이 없습니다.`,
        );
        return;
      }
      if (outcome.result.notice) problems.push(outcome.result.notice);
      segments.push({
        bookName: ref.bookName,
        chapter: ref.chapter,
        wholeChapter: ref.verseStart === undefined,
        verses,
      });
    });
    for (const p of problems) new Notice(p);
    if (segments.length === 0) return;

    const block = formatSegments(
      segments,
      {
        version: suggestion.version,
        secondaryVersion: suggestion.secondary,
        format: this.plugin.settings.insertFormat,
        verseNewline: this.plugin.settings.verseNewline,
      },
      "insert",
    );
    // 콜아웃이 위·아래 글과 붙어 한 덩어리가 되지 않게 필요한 빈 줄을 더한다
    const line = ctx.editor.getLine(ctx.start.line);
    const padded = padBlock(block, {
      before: line.slice(0, ctx.start.ch),
      after: ctx.end.line === ctx.start.line ? line.slice(ctx.end.ch) : "",
      prevLine: ctx.start.line > 0 ? ctx.editor.getLine(ctx.start.line - 1) : undefined,
    });
    ctx.editor.replaceRange(padded, ctx.start, ctx.end);
  }
}
