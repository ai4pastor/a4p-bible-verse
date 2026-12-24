/** 시험용 obsidian 대역 — 볼트를 만지는 모듈이 쓰는 것만 흉내 낸다 (실제 앱 동작이 아니다) */
export class TAbstractFile {
  path = "";
  name = "";
}
export class TFile extends TAbstractFile {
  extension = "md";
  stat = { mtime: 1 };
  get basename() {
    return this.name.replace(/\.md$/, "");
  }
}
export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];
}
export const Platform = { isMobile: false };
export const getLinkpath = (s: string) => s.split("#")[0];
export class App {}
