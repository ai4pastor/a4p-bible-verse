import { TFile, TFolder } from "obsidian";
import { BibleData } from "../../src/bible-data";
import { VerseIndex } from "../../src/verse-index";

/** 가짜 볼트 — 폴더·파일을 메모리에 두고 BibleData · VerseIndex를 붙인다 (본문은 지어낸 글) */
export function fakeVault() {
  // window.setTimeout — 시험 환경(node)에는 window가 없다
  (globalThis as unknown as { window: unknown }).window ??= globalThis;
  const all = new Map<string, TFile | TFolder>();
  const body = new Map<string, string>();
  const ctl = { gate: null as Promise<void> | null, fail: new Set<string>(), saved: 0 };
  const note = (text: string) => `## 📜 본문\n> [!quote] 새번역\n> ${text}\n`;

  const folder = (path: string): TFolder => {
    const found = all.get(path);
    if (found instanceof TFolder) return found;
    const f = new TFolder();
    f.path = path;
    f.name = path.split("/").pop()!;
    all.set(path, f);
    const cut = path.lastIndexOf("/");
    if (cut > 0) folder(path.slice(0, cut)).children.push(f);
    return f;
  };
  const file = (path: string, text: string): TFile => {
    const f = new TFile();
    f.path = path;
    f.name = path.split("/").pop()!;
    all.set(path, f);
    body.set(path, note(text));
    folder(path.slice(0, path.lastIndexOf("/"))).children.push(f);
    return f;
  };
  const write = (f: TFile, text: string) => {
    body.set(f.path, note(text));
    f.stat = { ...f.stat, mtime: f.stat.mtime + 1 };
  };
  const remove = (path: string) => {
    const target = all.get(path);
    const parent = all.get(path.slice(0, path.lastIndexOf("/")));
    if (parent instanceof TFolder) parent.children = parent.children.filter((c) => c !== target);
    for (const key of [...all.keys()]) if (key === path || key.startsWith(`${path}/`)) all.delete(key);
  };

  const app = {
    vault: {
      getAbstractFileByPath: (p: string) => all.get(p) ?? null,
      cachedRead: async (f: TFile) => {
        const text = body.get(f.path);
        if (ctl.gate) await ctl.gate;
        if (ctl.fail.has(f.path) || text === undefined) throw new Error("ENOENT");
        return text;
      },
      adapter: {
        exists: async () => false,
        read: async () => "",
        write: async () => {
          ctl.saved++;
        },
      },
    },
    metadataCache: { getFileCache: () => null, resolvedLinks: {} },
  };
  const settings = {
    otPath: "성경/구약",
    ntPath: "성경/신약",
    commentaryPath: "",
    researchPath: "",
    sermonFolder: "",
    versionNames: ["새번역"],
  };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const data = new BibleData(app as any, () => settings as any);
  const index = new VerseIndex(app as any, data, () => [settings.otPath, settings.ntPath], "x.json");
  return { all, body, ctl, folder, file, write, remove, app, settings, data, index };
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
