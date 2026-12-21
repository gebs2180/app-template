/**
 * Hard but plausible values for the worst-case journey, taken from docs/worst-case-values.md (copied from gstack,
 * MIT; see that file's header). Tidy seed data never shows a long unbroken address, a right-to-left name or a
 * family emoji, so the journey fills the main screens with these and checks nothing breaks at phone width.
 *
 * `findOverflow` lists what sticks out of the window or is cut off inside its own box. It runs in the page.
 */
import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

/** The longest name in the list that still fits a 100-character limit. */
export const LONG_NAME = "Maximilian Alexander Featherstonehaugh-Wellington-Montgomery";

/** A long address with no break points. The tag keeps it unique per test; it is still one unbroken string. */
export function longEmail(): string {
  return `maximilian.alexander.featherstonehaugh+${randomUUID().slice(0, 8)}@engineering-operations.example.test`;
}

/**
 * Text values to fill free-text fields with, one per row. None starts with `=`, `+`, `-` or `@`, so a CSV export
 * keeps each one exactly as typed (those are the characters the export defuses).
 */
export const WORST_CASE_TEXTS: readonly string[] = [
  "José María Fernández de Córdoba",
  "Siobhán O'Sullivan-Ní Bhriain",
  "Zoë Łukasiewicz-Øvergård",
  "Pieter van der Berg III",
  "O",
  "王小明",
  "佐藤 健太郎",
  "김민준",
  "محمد عبد الرحمن",
  "נועה כהן",
  "Ana 🌻",
  "👩‍👩‍👧‍👦 Okafor",
  "Mun\u0303oz",
  LONG_NAME,
  "maximilian.alexander.featherstonehaugh@engineering-operations.example.test",
  "priya.raman+billing-notifications@example.test",
  "https://workspace.example.test/projects/2026/q4/customer-onboarding-redesign/files?view=grid&sort=modified",
  "https://bücher.example.test/katalog",
  "Datenschutzeinstellungen",
  "Benachrichtigungseinstellungen verwalten",
  "Käyttöoikeuksienhallinta",
  "Customer Experience and Platform Reliability Engineering",
  "Q4 board deck FINAL revised v7 (2).pdf",
  "تقرير Q4 Revenue النهائي",
  "0",
  "2,147,483,647",
  "1.234.567,89 €",
  "₹12,34,567.00",
  "١٬٢٣٤٬٥٦٧",
  "245%",
  "Wednesday, 29 September 2027",
];

/**
 * What doesn't fit, one line per problem (an empty list means the screen fits): the page scrolling sideways, an
 * element that sticks out past the window's left or right edge, and content wider than its own box, either spilling
 * out or cut off by a box that hides overflow (a cut-off value is fine only with a `title` showing it in full).
 * Only the innermost element of a spill and the outermost one past the edge are named. Skipped: containers meant to
 * scroll sideways and what is inside them, visually hidden elements (`sr-only` skip links and labels, which are
 * clipped to nothing), and the text inside a form field, which scrolls by design.
 */
export async function findOverflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const problems: string[] = [];
    const describe = (element: Element) => {
      const text = (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
      return `<${element.tagName.toLowerCase()}> "${text}"`;
    };
    if (document.documentElement.scrollWidth > width) {
      problems.push(`the page scrolls sideways: ${document.documentElement.scrollWidth}px wide in a ${width}px window`);
    }
    const skipped = (element: Element) => {
      for (let node: Element | null = element; node && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.clip !== "auto" || style.clipPath !== "none") return true;
        if (node !== element && (style.overflowX === "auto" || style.overflowX === "scroll")) return true;
      }
      return false;
    };
    const outside: Element[] = [];
    const spilling: Element[] = [];
    for (const element of document.body.querySelectorAll("*")) {
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const style = getComputedStyle(element);
      if (style.visibility === "hidden" || skipped(element)) continue;
      if (rect.right > width + 1 || rect.left < -1) outside.push(element);
      // A form field scrolls its own text by design: a long value in a field is not a break.
      const field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
      const scrolls = field || style.overflowX === "auto" || style.overflowX === "scroll";
      if (!scrolls && element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0) {
        if (!(element.hasAttribute("title") && style.overflowX !== "visible")) spilling.push(element);
      }
    }
    // Name only the outermost element past the edge: what is inside it is past the edge with it.
    for (const element of outside) {
      if (outside.some((other) => other !== element && other.contains(element))) continue;
      const rect = element.getBoundingClientRect();
      problems.push(`${describe(element)} runs from ${Math.round(rect.left)}px to ${Math.round(rect.right)}px`);
    }
    for (const element of spilling) {
      if (spilling.some((other) => other !== element && element.contains(other))) continue;
      const clips = getComputedStyle(element).overflowX !== "visible";
      problems.push(
        `${describe(element)} ${clips ? "is cut off" : "spills out"}: ${element.scrollWidth}px of content in ${element.clientWidth}px`,
      );
    }
    return problems;
  });
}
