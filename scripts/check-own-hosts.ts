/**
 * Fails when this app's Worker would serve, or call itself, a host that isn't the app's own. Every app deploys to the
 * same Cloudflare account and zone, so a route copied or mistyped in one app takes another app's traffic on the next
 * deploy, and a Worker named after another app replaces it. Runs in CI's lint job.
 *
 *   node scripts/check-own-hosts.ts
 *
 * Checked in wrangler.jsonc, at the top level and in every environment, against scripts/own-hosts.json:
 * - `route` and `routes`: each pattern's host must be on the list exactly. No wildcards.
 * - `vars.APP_URL`: https and a host on the list. The template's REPLACE_ME placeholder passes (a deploy refuses it),
 *   and so does http://localhost at the top level, which is local development.
 * - `name`: the listed Worker name, or that name with `-<environment>` inside an environment.
 * - no wrangler.json or wrangler.toml next to it, which Wrangler could read instead.
 *
 * It reads that file only, so it doesn't replace reading a change to how the app is built or deployed. A new host
 * (production's, at launch) goes on the list in the pull request that adds its route.
 *
 * Exit 0 when clean, 1 with a list of problems.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { experimental_readRawConfig } from "wrangler";

import { isMain } from "./lib/is-main.ts";

export const OWN_HOSTS_PATH = "scripts/own-hosts.json";
const CONFIG = "wrangler.jsonc";
const PLACEHOLDER_URL = "https://REPLACE_ME.example";

export interface OwnHosts {
  worker: string;
  /** Lower case, exact. */
  hosts: string[];
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads the list. Throws when a part is missing or a host isn't a plain host name. */
export function parseOwnHosts(text: string): OwnHosts {
  const raw: unknown = JSON.parse(text);
  if (!isObject(raw)) throw new Error(`${OWN_HOSTS_PATH}: not an object`);
  const { worker, hosts } = raw;
  if (typeof worker !== "string" || worker === "") throw new Error(`${OWN_HOSTS_PATH}: "worker" is missing`);
  if (!Array.isArray(hosts) || hosts.length === 0) throw new Error(`${OWN_HOSTS_PATH}: "hosts" is missing or empty`);
  return {
    worker,
    hosts: hosts.map((host: unknown) => {
      if (typeof host !== "string" || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) {
        throw new Error(`${OWN_HOSTS_PATH}: not a lower-case host name: ${JSON.stringify(host)}`);
      }
      return host;
    }),
  };
}

/** One route's host, from "host/path", "https://host/path" or { pattern }. Undefined when it can't be read. */
function routeHost(route: unknown): string | undefined {
  const pattern = isObject(route) ? route.pattern : route;
  if (typeof pattern !== "string") return undefined;
  return pattern
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/s, "")
    .toLowerCase();
}

function urlProblem(own: OwnHosts, value: unknown, local: boolean): boolean {
  if (value === undefined || value === PLACEHOLDER_URL) return false;
  if (typeof value !== "string" || !URL.canParse(value)) return true;
  const url = new URL(value);
  if (local && url.protocol === "http:" && url.hostname === "localhost") return false;
  return url.protocol !== "https:" || !own.hosts.includes(url.host);
}

/** The problems in one parsed wrangler.jsonc. */
export function findProblems(own: OwnHosts, config: Json): string[] {
  const problems: string[] = [];
  const environments: [string, unknown][] = [["", config]];
  if (isObject(config.env)) environments.push(...Object.entries(config.env));
  else if (config.env !== undefined) problems.push("env: not an object");

  for (const [name, block] of environments) {
    const at = (key: string) => (name === "" ? key : `env.${name}.${key}`);
    if (!isObject(block)) {
      problems.push(`env.${name}: not an object`);
      continue;
    }
    const routes = block.routes ?? [];
    if (!Array.isArray(routes)) problems.push(`${at("routes")}: not a list`);
    const all: [string, unknown][] = (Array.isArray(routes) ? routes : []).map((route) => [at("routes"), route]);
    if (block.route !== undefined) all.push([at("route"), block.route]);
    for (const [where, route] of all) {
      const host = routeHost(route);
      if (host === undefined || !own.hosts.includes(host)) {
        problems.push(`${where}: ${JSON.stringify(route)} is not one of this app's own hosts`);
      }
    }
    const url = isObject(block.vars) ? block.vars.APP_URL : undefined;
    if (urlProblem(own, url, name === "")) {
      problems.push(`${at("vars.APP_URL")}: ${JSON.stringify(url)} is not https on one of this app's own hosts`);
    }
    const names = name === "" ? [own.worker] : [undefined, own.worker, `${own.worker}-${name}`];
    if (!names.includes(block.name as string | undefined)) {
      problems.push(`${at("name")}: ${JSON.stringify(block.name)} is not this app's Worker (${own.worker})`);
    }
  }
  return problems;
}

/** Checks the app in `root`. Throws when a file is missing or can't be read, which fails the check too. */
export function check(root: string): string[] {
  const own = parseOwnHosts(readFileSync(join(root, OWN_HOSTS_PATH), "utf8"));
  const { rawConfig } = experimental_readRawConfig({ config: join(root, CONFIG) });
  const others = ["wrangler.json", "wrangler.toml"].filter((file) => existsSync(join(root, file)));
  return [
    ...findProblems(own, rawConfig as Json),
    ...others.map((file) => `${file}: Wrangler could read it instead of ${CONFIG}; keep one configuration file`),
  ];
}

if (isMain(import.meta.url)) {
  const problems = check(process.cwd());
  if (problems.length === 0) {
    console.log("Hosts: every route and address is this app's own.");
  } else {
    for (const problem of problems) console.error(problem);
    console.error(
      `\nThis app's own Worker name and hosts are listed in ${OWN_HOSTS_PATH}, which only the owner changes.`,
    );
    process.exitCode = 1;
  }
}
