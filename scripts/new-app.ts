/**
 * Turns a fresh copy of the template into a new app: renames it everywhere it is named, then prints what is left
 * (databases, secrets, first deploy). See "Start a new app" in CLAUDE.md.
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
/** Shown in the UI, page titles and the email From name, so no quotes, angle brackets or backslashes. */
const NAME = /^[^"<>\\\n\r]{1,60}$/;
/** Ends up in app/lib/site.ts on one line, so keep it short enough for the formatter. */
const DESCRIPTION = /^[^"<>\\\n\r]{1,100}$/;

export function validateOptions(options: NewAppOptions): string[] {
  const problems: string[] = [];
  if (!SLUG.test(options.slug) || options.slug.includes("--")) {
    problems.push(`Slug "${options.slug}" must be lowercase letters, digits and single dashes, starting with a letter`);
  }
  if (options.slug === TEMPLATE_SLUG) problems.push(`Pick a slug other than "${TEMPLATE_SLUG}"`);
  if (!NAME.test(options.name.trim())) problems.push("Name must be 1-60 characters without quotes, < > or \\");
  if (options.description !== undefined && !DESCRIPTION.test(options.description.trim())) {
    problems.push("Description must be 1-100 characters without quotes, < > or \\");
  }
  return problems;
}

export const TEMPLATE_PREVIEW_HOST = "template.autoshed.app";
export const PREVIEW_HOST_PLACEHOLDER = "REPLACE_WITH_PREVIEW_HOST";

/**
 * A new app must not deploy onto the template's preview: reset its host (Custom Domain and APP_URL) and the
 * preview and production D1 ids to placeholders. The config check and `wrangler deploy` refuse placeholders.
 * The lab account id stays: every app deploys to the same account.
 */
export function resetDeployTargets(wrangler: string): string {
  let databaseName = "";
  return wrangler
    .replaceAll(TEMPLATE_PREVIEW_HOST, PREVIEW_HOST_PLACEHOLDER)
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

/** The files the template's name appears in. Each edit returns the new content. */
function edits(options: NewAppOptions): Record<string, (content: string) => string> {
  const { slug, name } = options;
  const description = options.description?.trim();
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
    "wrangler.jsonc": (content) =>
      resetDeployTargets(content).replaceAll(TEMPLATE_SLUG, slug).replaceAll(TEMPLATE_NAME, name),
    "app/lib/site.ts": (content) => {
      let next = content.replace(/name:\s*".*?",/s, `name: ${JSON.stringify(name)},`);
      if (description) next = next.replace(/description:\s*".*?",/s, `description: ${JSON.stringify(description)},`);
      return next;
    },
    "DESIGN.md": (content) => content.replaceAll(TEMPLATE_NAME, name),
    "README.md": (content) => content.replaceAll(TEMPLATE_NAME, name).replaceAll(TEMPLATE_SLUG, slug),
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
  return `Next steps (CLAUDE.md, "Start a new app", has the details):
  1. npm run setup        local .dev.vars and local database
  2. npm run dev          http://localhost:5173
  3. Zach: create the databases and paste their ids into wrangler.jsonc (env.preview, env.production):
       npx wrangler d1 create ${slug}-preview
       npx wrangler d1 create ${slug}-production
  4. In wrangler.jsonc, set the preview host (${PREVIEW_HOST_PLACEHOLDER}, in routes and APP_URL), APP_URL and
     EMAIL_FROM for production, then npm run typegen. docs/deploy.md has the first deploy, step by step.
  5. Zach: set the secrets for each environment (npx wrangler secret put <NAME> --env preview):
       BETTER_AUTH_SECRET, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, RESEND_API_KEY
  6. Zach: first deploy: npm run db:migrate:preview && npm run deploy:preview
  7. npm run smoke -- <preview URL>`;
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
