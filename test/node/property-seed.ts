/**
 * How every property test (`*.property.test.ts`) runs fast-check: from one fixed seed, so a run in CI and a run on
 * a laptop generate the same cases, and a failure reproduces. Shared by the Node tests (this folder) and the
 * Workers tests (test/workers/property.ts), so it imports nothing that only one of them has.
 *
 * A failing property names its seed and the path to the smallest failing case it found:
 *
 *   Property failed after 4 cases (seed 20261219, path "3:0:0:0:1:1").
 *   Replay: FAST_CHECK_SEED=20261219 FAST_CHECK_PATH=3:0:0:0:1:1 npx vitest run <this test file> -t "<this test>"
 *
 * Passing both back replays only that case. `FAST_CHECK_SEED=random` runs from a new seed. docs/property-tests.md
 * has the commands.
 */
import type fc from "fast-check";

/** The seed every property test runs from unless FAST_CHECK_SEED says otherwise. Changing it changes every case. */
export const FIXED_SEED = 20261219;

/**
 * A property against the database runs many cases, and shrinks a failure by running more: give each such test this
 * long instead of Vitest's 5 seconds. Passing runs take a few seconds.
 */
export const PROPERTY_TIMEOUT_MS = 120_000;

/**
 * How long one property may run and shrink. After this, fast-check stops and reports the smallest failing case it
 * has so far, well before Vitest's timeout would end the test with no counterexample at all. A property that
 * hasn't failed by then fails as interrupted: it is far too slow.
 */
export const PROPERTY_TIME_LIMIT_MS = 60_000;

/** The seed for a FAST_CHECK_SEED value: the fixed one when unset, a new one for "random". */
export function seedFrom(raw: string | undefined, random: () => number = () => Date.now() % 2 ** 31): number {
  const value = raw?.trim() ?? "";
  if (value === "") return FIXED_SEED;
  if (value === "random") return random();
  if (!/^-?\d+$/.test(value)) throw new Error(`FAST_CHECK_SEED must be an integer or "random", not "${value}"`);
  return Number(value);
}

/**
 * `propertyRun(cases)` for one test project: the parameters for `fc.assert`, with the seed (and the path, when
 * replaying) read from `settings`, and a failure message that carries the command to replay it.
 */
export function propertyRunFrom(settings: { FAST_CHECK_SEED?: string; FAST_CHECK_PATH?: string }) {
  const seed = seedFrom(settings.FAST_CHECK_SEED);
  const path = settings.FAST_CHECK_PATH?.trim() ?? "";

  return function propertyRun<T>(numRuns: number): fc.Parameters<T> {
    return {
      seed,
      numRuns,
      ...(path ? { path } : {}),
      interruptAfterTimeLimit: PROPERTY_TIME_LIMIT_MS,
      markInterruptAsFailure: true,
      reporter(details) {
        if (!details.failed) return;
        if (details.interrupted && details.counterexample === null) {
          throw new Error(
            `Property stopped after ${PROPERTY_TIME_LIMIT_MS / 1000} seconds and ${details.numRuns} of ${numRuns} cases, with no failure found (seed ${details.seed}).`,
          );
        }
        const found = `seed ${details.seed}, path "${details.counterexamplePath ?? ""}"`;
        const replay = `FAST_CHECK_SEED=${details.seed} FAST_CHECK_PATH=${details.counterexamplePath ?? ""}`;
        const cause = details.errorInstance instanceof Error ? details.errorInstance : undefined;
        throw new Error(
          [
            `Property failed after ${details.numRuns} cases (${found}).`,
            `Replay: ${replay} npx vitest run <this test file> -t "<this test>"   (docs/property-tests.md)`,
            `Counterexample: ${JSON.stringify(details.counterexample, null, 1)}`,
            cause ? `Cause: ${cause.message}` : "",
          ].join("\n"),
          { cause },
        );
      },
    };
  };
}
