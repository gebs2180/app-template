/**
 * Turns a fresh copy of the template into a new app: renames it everywhere it is named, then prints what is left
 * (databases, secrets, first deploy). See "Start a new app" in AGENTS.md.
 *
 *   npm run new-app -- <slug> "<Display name>" ["<One-line description>"]
 *   npm run new-app -- card-ledger "Card Ledger" "Keep track of a card collection."
 *
 * The slug names the Worker and its D1 databases. Run once, on a fresh copy; --force runs it again anyway.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { isMain } from "./lib/is-main.ts";

export const TEMPLATE_SLUG = "app-template";
export const TEMPLATE_NAME = "App Template";

export interface NewAppOptions {
  slug: string;
  name: string;
  description?: string | undefined;
}

/** Lowercase letters, digits and dashes; starts with a letter; at most 40 characters (Worker and D1 names). */
const SLUG = /^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
/**
 * Shown in the UI, page titles and the email From name, so nothing the mail Worker refuses in a sender: quotes, angle
 * brackets, backslashes, or a character that could start another address.
 */
const NAME = /^[^\p{Cc}"<>\\,;:@]{1,60}$/u;
/** Ends up in app/lib/site.ts on one line, so keep it short enough for the formatter. */
const DESCRIPTION = /^[^"<>\\\n\r]{1,100}$/;

export function validateOptions(options: NewAppOptions): string[] {
  const problems: string[] = [];
  if (!SLUG.test(options.slug) || options.slug.includes("--")) {
    problems.push(`Slug "${options.slug}" must be lowercase letters, digits and single dashes, starting with a letter`);
  }
  if (options.slug === TEMPLATE_SLUG) problems.push(`Pick a slug other than "${TEMPLATE_SLUG}"`);
  if (previewHost(options.slug) === TEMPLATE_PREVIEW_HOST) {
    problems.push(`Pick another slug: ${TEMPLATE_PREVIEW_HOST} is the template's own preview`);
  }
  if (!NAME.test(options.name.trim())) problems.push("Name must be 1-60 characters without quotes, < > \\ or , ; : @");
  if (options.description !== undefined && !DESCRIPTION.test(options.description.trim())) {
    problems.push("Description must be 1-100 characters without quotes, < > or \\");
  }
  return problems;
}

export const TEMPLATE_PREVIEW_HOST = "template.autoshed.app";

/** Lab apps each live on their own subdomain. */
export const previewHost = (slug: string) => `${slug}.autoshed.app`;

/**
 * Replaces the template's preview host, slug and name in one pass, so a new value that happens to contain one of
 * them (a slug like "my-app-template") isn't replaced again.
 */
function renameText({ slug, name }: NewAppOptions): (content: string) => string {
  const replacements: Record<string, string> = {
    [TEMPLATE_PREVIEW_HOST]: previewHost(slug),
    [TEMPLATE_SLUG]: slug,
    [TEMPLATE_NAME]: name,
  };
  const pattern = new RegExp(
    Object.keys(replacements)
      .map((text) => text.replaceAll(".", "\\."))
      .join("|"),
    "g",
  );
  return (content) => content.replace(pattern, (match) => replacements[match] ?? match);
}

/**
 * A new app must not deploy onto the template's databases: reset the preview and production D1 ids to placeholders,
 * which `wrangler deploy` refuses. The lab account id stays: every app deploys to the same account.
 *
 * Nor may it keep the template's Turnstile site key, whose widget works only on the template's host. Empty, not a
 * placeholder: with the waitlist on, the deployed Worker then answers 500 and its log names the missing setting,
 * where a made-up key would show visitors a spam check that never passes.
 */
export function resetDeployTargets(wrangler: string): string {
  let databaseName = "";
  return wrangler
    .replace(/"TURNSTILE_SITE_KEY":\s*"[^"]*"/g, '"TURNSTILE_SITE_KEY": ""')
    .split("\n")
    .map((line) => {
      databaseName = /"database_name":\s*"([^"]*)"/.exec(line)?.[1] ?? databaseName;
      const environment = /-(preview|production)$/.exec(databaseName)?.[1];
      if (!environment || !/"database_id":/.test(line)) return line;
      const placeholder = `REPLACE_WITH_${environment.toUpperCase()}_DATABASE_ID`;
      return line.replace(/"database_id":\s*"[^"]*"/, `"database_id": "${placeholder}"`);
    })
    .join("\n");
}

/** The template's own preview takes no sign-ups. A new app starts from the default instead: "open" in every environment. */
export function resetAccessMode(wrangler: string): string {
  return wrangler.replace(/^ *\/\/ Template only:[^\n]*\n( *"ACCESS_MODE": )"closed"/m, '$1"open"');
}

/** The README opens by describing the template: describe the new app instead. */
function describeInReadme(content: string, description: string | undefined): string {
  const origin = [
    "Built from [gebs2180/app-template](https://github.com/gebs2180/app-template), the golden template of the",
    "Autonomous App Lab: a server-rendered React app on Cloudflare Workers with accounts, a database and payments.",
    "The lab's plan and decisions live in [gebs2180/autonomy](https://github.com/gebs2180/autonomy).",
  ].join("\n");
  const intro = description ? `${description}\n\n${origin}` : origin;
  return content.replace(/The golden template every[\s\S]*?(?=\n\n)/, () => intro);
}

/** AGENTS.md's "What this is" describes the template: say which app this is instead. */
function describeInAgentsMd(content: string, { slug, name, description }: NewAppOptions): string {
  const templateSentence = "Every app in the Autonomous App Lab starts as a copy of it.";
  if (!content.includes(templateSentence)) return content;
  const about = `This app is **${name}** (\`${slug}\`).${description ? ` ${description.trim()}` : ""}`;
  return content
    .replace("## What this is\n\n", () => `## What this is\n\n${about}\n\n`)
    .replace(templateSentence, "It started as a copy of `gebs2180/app-template`.");
}

/** The files that name the template. Each edit returns the new content. */
function edits(options: NewAppOptions): Record<string, (content: string) => string> {
  const { slug, name } = options;
  const description = options.description?.trim();
  const rename = renameText(options);
  const json = (update: (value: Record<string, unknown>) => void) => (content: string) => {
    const value = JSON.parse(content) as Record<string, unknown>;
    update(value);
    return `${JSON.stringify(value, null, 2)}\n`;
  };
  return {
    "package.json": json((pkg) => {
      pkg.name = slug;
    }),
    "package-lock.json": json((lock) => {
      lock.name = slug;
      const root = (lock.packages as Record<string, Record<string, unknown>> | undefined)?.[""];
      if (root) root.name = slug;
    }),
    "wrangler.jsonc": (content) => rename(resetAccessMode(resetDeployTargets(content))),
    "scripts/own-hosts.json": rename,
    "app/lib/site.ts": (content) => {
      let next = content.replace(/name:\s*".*?",/s, () => `name: ${JSON.stringify(name)},`);
      if (description) {
        next = next.replace(/description:\s*".*?",/s, () => `description: ${JSON.stringify(description)},`);
      }
      return next;
    },
    "DESIGN.md": rename,
    // Rename first: the new intro links to the template, which must keep its name.
    "README.md": (content) => describeInReadme(rename(content), description),
    "AGENTS.md": (content) => describeInAgentsMd(content, options),
    "docs/deploy.md": rename,
    "docs/ops/runbook.md": rename,
    "docs/ops/monitoring.md": rename,
  };
}

/** Renames the app in `root`. Returns the files it changed. Throws if the options are invalid or it already ran. */
export function renameApp(root: string, options: NewAppOptions, { force = false } = {}): string[] {
  const problems = validateOptions(options);
  if (problems.length) throw new Error(problems.join("\n"));

  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { name?: string };
  if (pkg.name !== TEMPLATE_SLUG && !force) {
    throw new Error(`This copy is already named "${pkg.name}". Pass --force to rename it again.`);
  }

  const changed: string[] = [];
  for (const [file, edit] of Object.entries(edits({ ...options, name: options.name.trim() }))) {
    const path = resolve(root, file);
    const before = readFileSync(path, "utf8");
    const after = edit(before);
    if (after !== before) {
      writeFileSync(path, after, "utf8");
      changed.push(file);
    }
  }
  return changed;
}

export function nextSteps({ slug }: NewAppOptions): string {
  return `Next steps (AGENTS.md, "Start a new app", has the details):
  1. npm run setup        local .dev.vars and local database
  2. npm run dev          http://localhost:5173
  3. Commit the renamed files.
  4. Deploy the preview at https://${previewHost(slug)} by following docs/deploy.md. Zach runs every step that
     changes Cloudflare or Stripe, starting with:
       npx wrangler d1 create ${slug}-preview --config wrangler.jsonc
     Then put two values in wrangler.jsonc: the new database's id, and TURNSTILE_SITE_KEY in env.preview.vars, from
     a new Turnstile widget for ${previewHost(slug)} (docs/deploy.md, step 3a). It is empty now: while the waitlist
     is on, the deployed app answers 500 until it is set.
  5. Production comes later: create ${slug}-production, then set its database id, APP_URL and routes (its host) in
     wrangler.jsonc, and add that host to scripts/own-hosts.json.
  Email needs no setup: it goes through the lab's mail Worker as "${slug}" (the MAIL binding in wrangler.jsonc).`;
}

function main(argv: string[]): void {
  const force = argv.includes("--force");
  const [slug, name, description] = argv.filter((arg) => arg !== "--force");
  if (!slug || !name) {
    console.error('Usage: npm run new-app -- <slug> "<Display name>" ["<One-line description>"] [--force]');
    process.exit(2);
  }
  const options = { slug, name, description };
  try {
    const changed = renameApp(process.cwd(), options, { force });
    console.log(`Renamed the app to "${name.trim()}" (${slug}). Changed: ${changed.join(", ")}\n`);
    console.log(nextSteps(options));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
