# Mutation testing

A one-off Stryker run on the landing-page stack, to see whether its tests would notice a wrong change. Stryker
makes small changes to the code (a flipped condition, an emptied string, a removed call), one at a time, and runs
the tests against each. A change the tests miss "survives". Not part of CI: one run takes about 20 minutes.

## How to run

```powershell
npm.cmd run mutation
```

The config is `stryker.config.json`. The report lands in `reports/mutation/` (HTML and JSON, ignored by git).

Scope: `app/lib/waitlist.server.ts`, `rate-limit.server.ts`, `turnstile.server.ts`, `admin.server.ts`, `csv.ts`, the
admin page's loader and action (`app/routes/admin.tsx`, lines 22 to 42) and `app/routes/admin.waitlist-csv.ts`,
against the whole test suite.

Stryker is a pinned dev dependency (`@stryker-mutator/core` and `@stryker-mutator/vitest-runner`, no install
scripts) rather than an `npx` download, because its Vitest runner has to load this project's own Vitest and
Cloudflare pool, and pinned versions keep a rerun comparable. Two settings are needed for the Cloudflare pool:

- `vitest.related: false`: Stryker's "related tests" mode made workerd exit ("Worker exited unexpectedly").
- `maxTestRunnerReuse: 1`: reusing one Vitest instance across mutants crashed workerd after a few runs, and every
  later mutant was reported as a runtime error. A first run without it scored 76.58% with 164 runtime errors and is
  not a real result. Concurrency 2: more ran out of memory.

## Results (2026-12-09)

| File                               | Before     | After      |
| ---------------------------------- | ---------- | ---------- |
| `app/lib/admin.server.ts`          | 88.37%     | 100.00%    |
| `app/lib/csv.ts`                   | 94.12%     | 100.00%    |
| `app/lib/rate-limit.server.ts`     | 70.59%     | 88.24%     |
| `app/lib/turnstile.server.ts`      | 54.05%     | 81.08%     |
| `app/lib/waitlist.server.ts`       | 71.79%     | 73.08%     |
| `app/routes/admin.tsx` (22 to 42)  | 76.92%     | 76.92%     |
| `app/routes/admin.waitlist-csv.ts` | 100.00%    | 100.00%    |
| **Total (275 mutants)**            | **74.18%** | **84.73%** |
| Killed / survived / no coverage    | 204/62/9   | 233/38/4   |

"Before" already includes the fast-check property test for the CSV export (`test/node/csv.property.test.ts`).

### Tests added for the survivors that mattered

- Admin: a listed address whose email isn't confirmed gets 404; a traffic source with no rows shows zeros; blank
  name and answer export as empty cells.
- CSV: a value that starts with a tab or carriage return is defused even with no formula character after it.
- Rate limit: an IPv4 address written as IPv6 (`::ffff:203.0.113.9`) stays one address; `::1` and a long
  right-hand side after `::` group into the right /64; counters older than a day are deleted and newer ones kept;
  keys are `<purpose>:<64 hex>`, the same for one /64, different for another /64 and for another purpose.
- Turnstile: no token, or one longer than 2,048 characters, fails without calling Cloudflare; no `remoteip` is
  sent when the address is unknown; the request is a POST; an error status fails even if its body says success.
- Waitlist: the overall hourly limit still holds half an hour into the window.

### Survivors left, and why

- **Log event names and fields** (waitlist, Turnstile, admin delete; 17 mutants). The tests don't read logs, and a
  wrong log line breaks no behavior.
- **User-facing messages** (zod messages and refusals in `waitlist.server.ts`, error strings and the `{ error: null }` result in the admin action;
  12 mutants). Template copy that each app rewrites; the tests check status codes and that nothing is stored.
- **Equivalent mutants** (no test can tell them apart):
  - `rate-limit.server.ts` L28 `row?.count` → `row.count`: the upsert always returns a row.
  - L37 `":"` → `""` in the IPv4 check: an address without `:` contains `.` and returns on the other branch.
  - L40 and L41 in `networkOf`: the changed values only alter groups after the fourth, which the /64 drops, or
    malformed addresses with fewer than eight groups and no `::`.
  - L53 `extractable: true`: the key never leaves the function.
  - `waitlist.server.ts` L90 `onConflictDoNothing({})`: email is the only unique column a new row can collide on.
  - `waitlist.server.ts` L59 `??` → `&&` and `?.` → `.`: zod always reports at least one issue with a message.
  - `waitlist.server.ts` L64 purpose `"waitlist"` → `""`: one purpose is used today, so no key collides.
- **No coverage** (4): defensive fallbacks never reached in practice: the `max + 1` default when the upsert returns
  nothing, the `""` default for the first split part, the `"unknown"` address when `cf-connecting-ip` is missing
  (Cloudflare always sets it), and the fallback form message.

## Bug found

The fast-check property test found that the CSV export didn't defuse the full-width at sign (`＠`, U+FF20), which
some spreadsheets read as `@`. `defuseCell` (`app/lib/csv.ts`) now also defuses the full-width forms of `=`, `+`,
`-` and `@`.
