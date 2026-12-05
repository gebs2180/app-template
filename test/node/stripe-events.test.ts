/**
 * Keeps every `stripe listen --events ...` command in the docs, and the webhook endpoint's event list in the deploy
 * runbook, in step with the events the webhook handles. The Stripe CLI requires `--events`, so a missing event would
 * silently never reach the local webhook.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { WEBHOOK_EVENTS } from "../../app/lib/stripe-events.ts";

const root = resolve(import.meta.dirname, "../..");
const DOCS = ["README.md", "CLAUDE.md", ".dev.vars.example", "app/routes/api.stripe-webhook.ts"];
const EVENT_NAME = /\b(?:checkout\.session|charge(?:\.dispute)?)\.[a-z_]+/g;

describe("docs/deploy.md", () => {
  it("subscribes the webhook endpoint to exactly the handled events", () => {
    const runbook = readFileSync(resolve(root, "docs/deploy.md"), "utf8");
    const listed = new Set(runbook.match(EVENT_NAME));
    expect([...listed].sort()).toEqual([...WEBHOOK_EVENTS].sort());
  });
});

describe("stripe listen commands", () => {
  for (const file of DOCS) {
    it(`${file} forwards exactly the handled events`, () => {
      const text = readFileSync(resolve(root, file), "utf8");
      const commands = [...text.matchAll(/stripe listen([^`\n]*)/g)].map((match) => match[1] ?? "");
      const withForward = commands.filter((command) => command.includes("--forward-to"));
      expect(withForward.length, `${file} has no stripe listen --forward-to command`).toBeGreaterThan(0);
      for (const command of withForward) {
        const events = /--events\s+(\S+)/.exec(command)?.[1]?.split(",");
        expect(events?.sort()).toEqual([...WEBHOOK_EVENTS].sort());
      }
    });
  }
});
