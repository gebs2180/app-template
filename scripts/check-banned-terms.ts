/**
 * Fails when tracked files use a banned trademark term: other companies' names stay out of app code, copy, assets,
 * test data and docs without Zach's written legal OK (CLAUDE.md, "Trademarks"). Runs in CI's lint job.
 *
 *   node scripts/check-banned-terms.ts
 *
 * The terms, the files whose content is checked, the files whose names are checked, and the lines allowed to name a
 * term (the docs that state the rule) are in scripts/banned-terms.json. Exit 0 when clean, 1 with a list of hits.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { isMain } from "./lib/is-main.ts";

export const CONFIG_PATH = "scripts/banned-terms.json";

export interface Allow {
  path: string;
  contains: string;
  reason?: string;
}

export interface BannedTermsConfig {
  terms: string[];
  content: string[];
  filenames: string[];
  allow: Allow[];
}

export interface Hit {
  path: string;
  /** 0 for a file name. */
  line: number;
  term: string;
  text: string;
}

/** Lower case without accents, so "Café", "CAFE" and a decomposed "Cafe" + U+0301 compare equal. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** One pattern per term, on folded text: a space in a term also matches a dash, an underscore or nothing. */
export function termPatterns(terms: string[]): { term: string; pattern: RegExp }[] {
  const seen = new Set<string>();
  const out: { term: string; pattern: RegExp }[] = [];
  for (const term of terms) {
    const words = fold(term).trim().split(/\s+/).filter(Boolean);
    const key = words.join(" ");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ term, pattern: new RegExp(words.map(escapeRegExp).join("[\\s_-]*")) });
  }
  return out;
}

/** Glob to RegExp: `*` stays within one folder, `**` crosses folders. */
export function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        out += "(?:.*/)?";
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
    } else if (c === "*") out += "[^/]*";
    else out += escapeRegExp(c ?? "");
  }
  return new RegExp(`^${out}$`);
}

function matchesAny(globs: string[]): (path: string) => boolean {
  const res = globs.map(globToRegExp);
  return (path) => res.some((re) => re.test(path));
}

interface Compiled {
  patterns: { term: string; pattern: RegExp; multiWord: boolean }[];
  checksName: (path: string) => boolean;
  checksContent: (path: string) => boolean;
}

const compiledConfigs = new WeakMap<BannedTermsConfig, Compiled>();

function compile(config: BannedTermsConfig): Compiled {
  let compiled = compiledConfigs.get(config);
  if (!compiled) {
    compiled = {
      patterns: termPatterns(config.terms).map((p) => ({ ...p, multiWord: /\s/.test(p.term.trim()) })),
      checksName: matchesAny(config.filenames),
      checksContent: matchesAny(config.content),
    };
    compiledConfigs.set(config, compiled);
  }
  return compiled;
}

/**
 * The hits in one file's path and, for text files matched by `content`, its lines. An allowlisted text is removed
 * from its line before the line is checked, so the rest of that line still counts. A term of several words is also
 * found when a line break splits it (Markdown wraps at 120 columns): the hit is reported on its first line.
 */
export function findHits(config: BannedTermsConfig, path: string, read: () => Buffer): Hit[] {
  const { patterns, checksName, checksContent } = compile(config);
  const hits: Hit[] = [];
  if (checksName(path)) {
    const foldedPath = fold(path);
    for (const { term, pattern } of patterns) {
      if (pattern.test(foldedPath)) hits.push({ path, line: 0, term, text: path });
    }
  }
  if (path === CONFIG_PATH || !checksContent(path)) return hits;

  const buf = read();
  if (buf.includes(0)) return hits; // Binary: only its name is checked.
  const allowed = config.allow.filter((a) => a.path === path).map((a) => fold(a.contains));
  const lines = buf.toString("utf8").split(/\r?\n/);
  const folded = lines.map((line) => allowed.reduce((text, a) => text.split(a).join(" "), fold(line)));
  folded.forEach((text, index) => {
    const next = folded[index + 1];
    for (const { term, pattern, multiWord } of patterns) {
      const onLine = pattern.test(text);
      const acrossBreak =
        !onLine && multiWord && next !== undefined && !pattern.test(next) && pattern.test(`${text} ${next}`);
      if (onLine || acrossBreak) hits.push({ path, line: index + 1, term, text: (lines[index] ?? "").trim() });
    }
  });
  return hits;
}

function trackedFiles(root: string): string[] {
  const result = spawnSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr || String(result.error)}`);
  return result.stdout.split("\0").filter(Boolean);
}

export function checkRepo(root: string, config: BannedTermsConfig): Hit[] {
  return trackedFiles(root).flatMap((path) => findHits(config, path, () => readFileSync(resolve(root, path))));
}

function main(): void {
  const root = resolve(import.meta.dirname, "..");
  const config = JSON.parse(readFileSync(resolve(root, CONFIG_PATH), "utf8")) as BannedTermsConfig;
  const hits = checkRepo(root, config);
  if (!hits.length) {
    console.log(`banned terms: none found (${config.terms.join(", ")})`);
    return;
  }
  console.error(`banned terms: ${hits.length} found. Remove them, or ask Zach (legal gate). See ${CONFIG_PATH}.`);
  for (const h of hits) {
    const where = h.line ? `${h.path}:${h.line}` : `${h.path} (file name)`;
    console.error(`  ${where}: "${h.term}": ${h.text.slice(0, 160)}`);
  }
  process.exitCode = 1;
}

if (isMain(import.meta.url)) main();
