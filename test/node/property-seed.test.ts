import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { FIXED_SEED, propertyRunFrom, seedFrom } from "./property-seed.ts";

describe("property test seed", () => {
  it("is the fixed seed unless FAST_CHECK_SEED is set", () => {
    expect(seedFrom(undefined)).toBe(FIXED_SEED);
    expect(seedFrom("")).toBe(FIXED_SEED);
    expect(seedFrom("  ")).toBe(FIXED_SEED);
  });

  it('takes an integer, or a new seed for "random"', () => {
    expect(seedFrom("42")).toBe(42);
    expect(seedFrom(" -7 ")).toBe(-7);
    expect(seedFrom("random", () => 1234)).toBe(1234);
  });

  it("refuses anything else, so a typo doesn't quietly run the fixed seed", () => {
    expect(() => seedFrom("abc")).toThrow(/FAST_CHECK_SEED/);
    expect(() => seedFrom("1.5")).toThrow(/FAST_CHECK_SEED/);
  });

  it("generates the same cases on every run", () => {
    const cases = () => {
      const seen: number[] = [];
      fc.assert(
        fc.property(fc.integer(), (value) => {
          seen.push(value);
        }),
        propertyRunFrom({})(20),
      );
      return seen;
    };
    expect(cases()).toEqual(cases());
    expect(new Set(cases()).size).toBeGreaterThan(1);
  });

  it("names the seed, the path and the replay command when a property fails", () => {
    const run = () =>
      fc.assert(
        fc.property(fc.integer({ min: 0, max: 100 }), (value) => value < 10),
        propertyRunFrom({ FAST_CHECK_SEED: "7" })(100),
      );
    expect(run).toThrow(/seed 7, path "[\d:]+"/);
    expect(run).toThrow(/Replay: FAST_CHECK_SEED=7 FAST_CHECK_PATH=[\d:]+ npx vitest run/);
    expect(run).toThrow(/Counterexample: \[\s*10\s*\]/);
  });
});
