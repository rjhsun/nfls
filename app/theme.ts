/** Light or dark colors. The colors themselves are in style.css. */
import { brightColor, isColor, PALETTE } from "../src/index.ts";
import { readSetting, writeSetting } from "./storage.ts";

const THEME = "nfls.theme";
export type Theme = "light" | "dark" | "system";

const systemIsDark = window.matchMedia("(prefers-color-scheme: dark)");
const stored = readSetting(THEME);
let chosen: Theme = stored === "light" || stored === "dark" ? stored : "system";

export const theme = (): Theme => chosen;
const isDark = () => document.documentElement.dataset.theme === "dark";

/** The page sets the first theme itself, in index.html, so that it never flashes white in dark mode. */
function apply(): void {
  document.documentElement.dataset.theme = chosen === "dark" || (chosen === "system" && systemIsDark.matches) ? "dark" : "light";
}

export function setTheme(theme: Theme): void {
  chosen = theme;
  writeSetting(THEME, theme);
  apply();
}

/** Calls `changed` when the computer switches between light and dark and the editor follows it. */
export function followSystem(changed: () => void): void {
  systemIsDark.addEventListener("change", () => {
    if (chosen !== "system") return;
    apply();
    changed();
  });
}

/** One of the colors in style.css, for drawing on a canvas. */
export const cssColor = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// ---- Colors that the user picks

/** How much a probe's color has to stand out from the dark sheet. 4.5 is the usual limit for readable text. */
const CONTRAST = 4.5;
/** The luminance of --bg in dark mode. */
const DARK_SHEET = luminance([0x1c, 0x1e, 0x22]);

function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** A probe's color as it is shown. Dark mode has brighter ones. A color from outside the palette gets lighter if it is too dark to see. */
export function shownColor(color: string): string {
  // A file can hold any text here, and this ends up in the page's styles.
  if (!isColor(color)) return shownColor(PALETTE[0]!.color);
  if (!isDark()) return color;
  if (brightColor(color) !== color) return brightColor(color);
  const picked = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  for (let white = 0; white < 1; white += 0.05) {
    const mixed = picked.map((v) => Math.round(v + (255 - v) * white));
    if ((luminance(mixed) + 0.05) / (DARK_SHEET + 0.05) >= CONTRAST) return `rgb(${mixed.join(" ")})`;
  }
  return "#fff";
}
