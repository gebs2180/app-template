import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  type BannedTermsConfig,
  CONFIG_PATH,
  checkRepo,
  findHits,
  fold,
  termPatterns,
} from "../../scripts/check-banned-terms.ts";

const repoRoot = resolve(import.meta.dirname, "../..");

// Made-up terms, so this file doesn't trip the real check.
const config: BannedTermsConfig = {
  terms: ["Zorblax", "Café Mondo", "cafe mondo"],
  content: ["app/**", "*.md"],
  filenames: ["**"],
  allow: [{ path: "RULES.md", contains: "no Zorblax names" }],
};

function hits(path: string, text: string) {
  return findHits(config, path, () => Buffer.from(text, "utf8"));
}

describe("banned terms", () => {
  it("folds case and accents, including decomposed accents", () => {
    expect(fold("CAFÉ")).toBe("cafe");
    expect(fold("Café")).toBe("cafe");
  });

  it("drops terms that fold to the same words", () => {
    expect(termPatterns(config.terms).map((t) => t.term)).toEqual(["Zorblax", "Café Mondo"]);
  });

  it("finds a term in content, with any case, accent or separator", () => {
    expect(hits("app/home.tsx", "const a = 1;\n<h1>ZORBLAX deals</h1>\n")).toEqual([
      { path: "app/home.tsx", line: 2, term: "Zorblax", text: "<h1>ZORBLAX deals</h1>" },
    ]);
    for (const text of ["cafe mondo", "CAFÉ-MONDO", "cafe_mondo", "cafémondo", "Café  Mondo"]) {
      expect(hits("app/x.ts", text)).toHaveLength(1);
    }
  });

  it("checks every file name, but content only in the configured files", () => {
    expect(hits("public/zorblax-logo.png", "\u0000binary")).toEqual([
      { path: "public/zorblax-logo.png", line: 0, term: "Zorblax", text: "public/zorblax-logo.png" },
    ]);
    expect(hits("tools/notes.txt", "Zorblax")).toEqual([]);
  });

  it("skips the content of binary files", () => {
    expect(hits("app/image.bin", "Zorblax\u0000")).toEqual([]);
  });

  it("allows only the listed text of an allowed file", () => {
    expect(hits("RULES.md", "- No Zorblax names without legal OK.")).toEqual([]);
    expect(hits("RULES.md", "Buy Zorblax cards")).toHaveLength(1);
    expect(hits("RULES.md", "- No Zorblax names, and no Café Mondo either.")).toHaveLength(1);
    expect(hits("README.md", "- No Zorblax names without legal OK.")).toHaveLength(1);
  });

  it("finds a term of several words split by a line break, once, on its first line", () => {
    expect(hits("README.md", "made by Café\nMondo, a studio")).toEqual([
      { path: "README.md", line: 1, term: "Café Mondo", text: "made by Café" },
    ]);
    expect(hits("README.md", "Café Mondo\nCafé Mondo")).toHaveLength(2);
    expect(hits("README.md", "Zorblax\nfoo")).toHaveLength(1);
  });

  it("finds nothing in this repository", () => {
    const real = JSON.parse(readFileSync(resolve(repoRoot, CONFIG_PATH), "utf8")) as BannedTermsConfig;
    expect(checkRepo(repoRoot, real)).toEqual([]);
  });
});
