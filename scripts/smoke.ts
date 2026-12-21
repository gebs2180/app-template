/**
 * Smoke test for a running app: local preview, a preview deployment or production.
 *
 *   npm run smoke -- http://localhost:5173
 *   npm run smoke -- https://my-app.autoshed.app
 *
 * Checks /healthz (Worker up, configuration valid, D1 answering), the home page and its security headers, that
 * the dashboard turns anonymous visitors away, and that the Stripe webhook refuses GET. When the home page has the
 * price click's "Choose plan", it must carry no payment link (scripts/lib/payment-links.ts). Read-only: it never signs
 * in or writes anything. Exits 1 if any check fails.
 */
import { isMain } from "./lib/is-main.ts";
import { paymentLinksIn } from "./lib/payment-links.ts";

export interface SmokeOptions {
  fetch?: typeof fetch;
  /** Attempts per check, to ride out cold starts and fresh deployments. */
  attempts?: number;
  delayMs?: number;
  log?: (line: string) => void;
}

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

/** What a check found: problems (empty when it passed) and an optional note to print on success. */
type Check = (response: Response) => Promise<{ problems: string[]; note?: string }>;

function headerProblems(response: Response, https: boolean): string[] {
  const problems: string[] = [];
  const csp = response.headers.get("content-security-policy") ?? "";
  if (!csp.includes("frame-ancestors 'none'")) problems.push("CSP is missing frame-ancestors 'none'");
  if (response.headers.get("x-content-type-options") !== "nosniff")
    problems.push("X-Content-Type-Options is not nosniff");
  if (!response.headers.get("referrer-policy")) problems.push("Referrer-Policy is missing");
  if (https && !response.headers.get("strict-transport-security"))
    problems.push("Strict-Transport-Security is missing");
  return problems;
}

function checks(baseUrl: URL): { name: string; path: string; check: Check }[] {
  const https = baseUrl.protocol === "https:";
  return [
    {
      name: "GET /healthz answers ok",
      path: "/healthz",
      check: async (response) => {
        if (response.status !== 200) {
          // A 503 names the failing check, e.g. {"migrations":["0002_x.sql"]}: run db:migrate:<env>.
          const checks = await response
            .json()
            .then((body) => JSON.stringify((body as { checks?: unknown }).checks))
            .catch(() => undefined);
          return { problems: [`status ${response.status}, expected 200${checks ? ` (checks: ${checks})` : ""}`] };
        }
        const body = (await response.json()) as {
          status?: string;
          environment?: string;
          version?: string;
          commit?: string;
        };
        if (body.status !== "ok") return { problems: [`status field is ${JSON.stringify(body.status)}`] };
        return {
          problems: [],
          note: `environment ${body.environment ?? "?"}, version ${body.version ?? "?"}, commit ${body.commit ?? "?"}`,
        };
      },
    },
    {
      name: "GET / renders the home page with security headers",
      path: "/",
      check: async (response) => {
        const html = await response.text();
        if (response.status !== 200) return { problems: [`status ${response.status}, expected 200`] };
        const problems = headerProblems(response, https);
        const links = html.includes("Choose plan") ? paymentLinksIn(html) : [];
        if (links.length) problems.push(`“Choose plan” is on the page beside a payment link: ${links.join(", ")}`);
        if (!(response.headers.get("content-type") ?? "").startsWith("text/html")) problems.push("not text/html");
        const csp = response.headers.get("content-security-policy") ?? "";
        if (!/script-src [^;]*'nonce-/.test(csp)) problems.push("CSP script-src has no nonce");
        return { problems };
      },
    },
    {
      name: "GET /dashboard sends anonymous visitors to sign-in",
      path: "/dashboard",
      check: async (response) => {
        await response.body?.cancel();
        const location = response.headers.get("location") ?? "";
        if (![302, 303].includes(response.status)) {
          return { problems: [`status ${response.status}, expected a redirect`] };
        }
        if (!location.includes("/sign-in?redirectTo=%2Fdashboard")) return { problems: [`redirects to ${location}`] };
        return { problems: [] };
      },
    },
    {
      name: "GET /api/stripe/webhook is refused",
      path: "/api/stripe/webhook",
      check: async (response) => {
        await response.body?.cancel();
        return { problems: response.status === 405 ? [] : [`status ${response.status}, expected 405`] };
      },
    },
  ];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function runSmoke(baseUrl: string, options: SmokeOptions = {}): Promise<CheckResult[]> {
  const doFetch = options.fetch ?? fetch;
  const attempts = options.attempts ?? 5;
  const delayMs = options.delayMs ?? 3000;
  const log = options.log ?? (() => {});
  const base = new URL(baseUrl);
  const results: CheckResult[] = [];

  for (const { name, path, check } of checks(base)) {
    let result: CheckResult = { name, ok: false, detail: "not run" };
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const response = await doFetch(new URL(path, base), {
          redirect: "manual",
          headers: { "User-Agent": "smoke-test/1.0" },
          signal: AbortSignal.timeout(15_000),
        });
        const { problems, note } = await check(response);
        result = { name, ok: problems.length === 0, detail: problems.length ? problems.join("; ") : (note ?? "") };
        // Retry only server errors: a wrong header or redirect won't fix itself.
        if (result.ok || response.status < 500) break;
      } catch (error) {
        result = { name, ok: false, detail: error instanceof Error ? error.message : String(error) };
      }
      if (attempt < attempts) {
        log(`  retrying "${name}" (${result.detail})`);
        await sleep(delayMs);
      }
    }
    log(`${result.ok ? "PASS" : "FAIL"}  ${name}${result.detail ? ` — ${result.detail}` : ""}`);
    results.push(result);
  }
  return results;
}

async function main(): Promise<void> {
  const baseUrl = process.argv[2];
  if (!baseUrl) {
    console.error("Usage: npm run smoke -- <base URL>, e.g. npm run smoke -- http://localhost:5173");
    process.exit(2);
  }
  console.log(`Smoke testing ${baseUrl}`);
  const results = await runSmoke(baseUrl, { log: (line) => console.log(line) });
  const failed = results.filter((result) => !result.ok).length;
  console.log(failed ? `${failed} check(s) failed.` : "All checks passed.");
  process.exit(failed ? 1 : 0);
}

if (isMain(import.meta.url)) await main();
