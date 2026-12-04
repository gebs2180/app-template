/**
 * Keeps DESIGN.md and app/app.css in step, and the palette WCAG 2.2 AA compliant in light and dark mode.
 * Change a color in both files; if a contrast check fails, adjust the color, not the threshold.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const css = readFileSync(resolve(root, "app/app.css"), "utf8");
const design = readFileSync(resolve(root, "DESIGN.md"), "utf8");

type Palette = Record<string, string>;
type Rgb = [number, number, number];

/** The theme colors every app must define (DESIGN.md names = CSS variable names). */
const CORE_TOKENS = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "border",
  "input",
  "ring",
];

function cssPalette(pattern: RegExp): Palette {
  const block = pattern.exec(css)?.[1];
  if (!block) throw new Error(`No CSS block matches ${pattern}`);
  const palette: Palette = {};
  for (const [, name, value] of block.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    if (name && value) palette[name] = value.trim();
  }
  return palette;
}

/** Reads `colors:` from DESIGN.md's front matter: top-level entries are light, the `dark:` group is dark. */
function designPalettes(): { light: Palette; dark: Palette } {
  const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(design)?.[1] ?? "";
  const lines = frontMatter.split(/\r?\n/);
  const light: Palette = {};
  const dark: Palette = {};
  let index = lines.indexOf("colors:") + 1;
  if (index === 0) throw new Error("DESIGN.md front matter has no colors");
  let group: Palette = light;
  for (; index < lines.length && lines[index]?.startsWith(" "); index++) {
    const line = lines[index] ?? "";
    if (/^ {2}dark:\s*$/.test(line)) group = dark;
    const match = /^( {2}| {4})([\w-]+):\s*"(.+)"$/.exec(line);
    if (match?.[2] && match[3]) (match[1] === "    " ? group : light)[match[2]] = match[3];
  }
  return { light, dark };
}

/** oklch() to linear sRGB (clamped to the sRGB gamut), per Björn Ottosson's OKLab definition. */
function toLinearRgb(color: string): Rgb {
  const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(color);
  if (!match) throw new Error(`Expected an oklch() color, got ${color}`);
  const [L, C, h] = match.slice(1).map(Number) as [number, number, number];
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  return [
    clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

const encode = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const decode = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

/** `top` at `alpha` opacity over `bottom`, blended the way browsers do (in gamma-encoded sRGB). */
function over(top: Rgb, bottom: Rgb, alpha: number): Rgb {
  return top.map((value, i) => decode(encode(value) * alpha + encode(bottom[i] ?? 0) * (1 - alpha))) as Rgb;
}

function contrast(a: Rgb, b: Rgb): number {
  const luminance = ([r, g, bl]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

const { light: designLight, dark: designDark } = designPalettes();
const modes = [
  { mode: "light", design: designLight, css: cssPalette(/:root\s*\{([^}]*)\}/), destructiveTint: 0.1 },
  {
    mode: "dark",
    design: designDark,
    css: cssPalette(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([^}]*)\}/),
    destructiveTint: 0.2,
  },
];

describe.each(modes)("$mode palette", ({ design: designPalette, css: cssColors, destructiveTint }) => {
  const color = (name: string) => toLinearRgb(cssColors[name] ?? `missing --${name}`);

  it("defines every core token in DESIGN.md with the same value as app/app.css", () => {
    expect(Object.keys(designPalette).sort()).toEqual([...CORE_TOKENS].sort());
    for (const name of CORE_TOKENS)
      expect({ name, value: cssColors[name] }).toEqual({ name, value: designPalette[name] });
  });

  it.each([
    ["foreground", "background"],
    ["card-foreground", "card"],
    ["primary-foreground", "primary"],
    ["secondary-foreground", "secondary"],
    ["muted-foreground", "background"],
    ["muted-foreground", "card"],
    ["muted-foreground", "muted"],
    ["accent-foreground", "accent"],
    ["destructive", "background"],
    ["destructive", "card"],
    // Links
    ["primary", "background"],
    ["primary", "card"],
  ])("text %s on %s reaches 4.5:1", (text, surface) => {
    expect(contrast(color(text), color(surface))).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps button labels at 4.5:1 in their hover and tinted states", () => {
    // Primary button hover is bg-primary/80; the destructive button is a destructive tint with destructive text.
    const primaryHover = over(color("primary"), color("background"), 0.8);
    expect(contrast(color("primary-foreground"), primaryHover)).toBeGreaterThanOrEqual(4.5);
    const destructiveButton = over(color("destructive"), color("background"), destructiveTint);
    expect(contrast(color("destructive"), destructiveButton)).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ["ring", "background"],
    ["ring", "card"],
    ["input", "background"],
    ["input", "card"],
    ["primary", "background"],
  ])("UI edge %s on %s reaches 3:1", (edge, surface) => {
    expect(contrast(color(edge), color(surface))).toBeGreaterThanOrEqual(3);
  });
});

describe("DESIGN.md", () => {
  it("names the font that app/app.css loads", () => {
    expect(css).toContain('"Atkinson Hyperlegible Next Variable"');
    for (const [, family] of design.matchAll(/fontFamily: (.+)/g)) expect(family).toBe("Atkinson Hyperlegible Next");
  });

  it("uses the section order of the DESIGN.md format", () => {
    const headings = [...design.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    expect(headings).toEqual([
      "Overview",
      "Colors",
      "Typography",
      "Layout",
      "Elevation & Depth",
      "Shapes",
      "Motion & Micro-interaction",
      "Voice & Content Strategy",
      "Components",
      "Do's and Don'ts",
    ]);
  });
});
