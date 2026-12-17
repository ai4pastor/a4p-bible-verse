import type BibleVersePlugin from "./main";
import {
  FONT_SCALE_DEFAULT,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  sanitizeFontScale,
  stepFontScale,
} from "./font-scale";

/**
 * 창 글자 크기 — 성경 구절 창과 설교 성경 지도 창이 같이 쓴다.
 *
 * 창을 감싼 틀(.modal-container)에 표시(bible-verse-font-host)와 배율(--bv-font-scale)을 달면,
 * styles.css가 그 창 안에서만 옵시디언의 글자 크기 변수(--font-ui-*)를 배율만큼 키운다.
 * 창 밖(편집기 · 다른 창 · 확인창)은 바뀌지 않는다.
 */
export function applyFontScale(containerEl: HTMLElement, percent: number) {
  containerEl.addClass("bible-verse-font-host");
  containerEl.style.setProperty("--bv-font-scale", String(sanitizeFontScale(percent) / 100));
}

/**
 * 「가− 100% 가+」 단추 — 누르면 바로 적용하고 설정에 기억한다. 가운데 숫자를 누르면 기본 크기.
 * @param containerEl 이 창의 .modal-container (Modal.containerEl)
 */
export function renderFontControl(
  parent: HTMLElement,
  plugin: BibleVersePlugin,
  containerEl: HTMLElement,
): HTMLElement {
  const wrap = parent.createDiv({ cls: "bible-verse-font" });
  const smaller = wrap.createEl("button", { cls: "bible-verse-font-btn is-smaller", text: "가" });
  const label = wrap.createEl("button", { cls: "bible-verse-font-btn is-value" });
  const larger = wrap.createEl("button", { cls: "bible-verse-font-btn is-larger", text: "가" });
  for (const btn of [smaller, label, larger]) btn.tabIndex = -1;
  smaller.title = "글자 작게";
  smaller.setAttribute("aria-label", "글자 작게");
  larger.title = "글자 크게";
  larger.setAttribute("aria-label", "글자 크게");

  const sync = () => {
    const value = sanitizeFontScale(plugin.settings.fontScale);
    label.setText(`${value}%`);
    label.title =
      value === FONT_SCALE_DEFAULT
        ? "글자 크기 (기본)"
        : `글자 크기 ${value}% — 누르면 기본 크기로`;
    smaller.disabled = value <= FONT_SCALE_MIN;
    larger.disabled = value >= FONT_SCALE_MAX;
    applyFontScale(containerEl, value);
  };
  const set = (value: number) => {
    if (value === plugin.settings.fontScale) return;
    plugin.settings.fontScale = value;
    sync();
    void plugin.persist();
  };
  smaller.addEventListener("click", () => set(stepFontScale(plugin.settings.fontScale, -1)));
  larger.addEventListener("click", () => set(stepFontScale(plugin.settings.fontScale, 1)));
  label.addEventListener("click", () => set(FONT_SCALE_DEFAULT));
  sync();
  return wrap;
}
