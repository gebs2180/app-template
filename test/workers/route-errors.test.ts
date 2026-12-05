import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { createRequestHandler, type ServerBuild } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleError } from "~/entry.server";
import { reportError } from "~/lib/observability.server";

import { createFetchHandler } from "../../workers/handler";
import { APP_URL, testEnv } from "./helpers";

type Loader = () => unknown;

function route(id: string, path: string, loader?: Loader, isPage = false) {
  return { id, parentId: "root", path, module: { loader, default: isPage ? () => null : undefined } };
}

/**
 * React Router's real request handling with the app's real `handleError`, around a small route table. Rendering is
 * stubbed: the real build only exists after `npm run build`.
 */
const build = {
  entry: {
    module: {
      default: (_request: Request, status: number, headers: Headers) => new Response("page", { status, headers }),
      handleError,
    },
  },
  routes: {
    root: { id: "root", path: "", module: { default: () => null } },
    page: route("page", "page", undefined, true),
    broken: route(
      "broken",
      "broken",
      () => {
        throw new Error("the database fell over");
      },
      true,
    ),
  },
  assets: { entry: { imports: [], module: "" }, routes: {}, url: "", version: "test" },
  basename: "/",
  publicPath: "/",
  assetsBuildDirectory: "",
  future: {},
  ssr: true,
  isSpaMode: false,
  prerender: [],
  routeDiscovery: { mode: "initial", manifestPath: "/__manifest" },
} as unknown as ServerBuild;

const requestHandler = createRequestHandler(build, "production");

let logged: { info: unknown[]; warn: unknown[]; error: unknown[] };

beforeEach(() => {
  logged = { info: [], warn: [], error: [] };
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((entry: unknown) => {
      logged[level].push(entry);
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function run(path: string, init?: RequestInit) {
  const ctx = createExecutionContext();
  const handler = createFetchHandler((request, context) => requestHandler(request, context));
  const response = await handler(new Request(`${APP_URL}${path}`, init), testEnv(), ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

function events(entries: unknown[]) {
  return entries.map((entry) => (entry as { event: string }).event);
}

describe("logging of route errors", () => {
  it.each(["/.env?token=do-not-log", "/wp-login.php", "/nope.data"])(
    "logs one info not-found event and no error for %s",
    async (path) => {
      const response = await run(path);

      expect(response.status).toBe(404);
      expect(logged.error).toEqual([]);
      expect(logged.warn).toEqual([]);
      expect(events(logged.info)).toEqual(["http.not_found", "http.request"]);
      expect(logged.info[0]).toMatchObject({
        level: "info",
        status: 404,
        statusText: "Not Found",
        method: "GET",
        path: path.split("?")[0],
      });
      expect(JSON.stringify(logged.info)).not.toContain("do-not-log");
    },
  );

  it("warns about other 4xx route errors", async () => {
    const response = await run("/page", { method: "POST", headers: { Origin: APP_URL } });

    expect(response.status).toBe(405);
    expect(logged.error).toEqual([]);
    expect(logged.warn).toHaveLength(1);
    expect(logged.warn[0]).toMatchObject({ event: "http.client_error", status: 405, path: "/page" });
  });

  it("still logs a thrown error as error.unhandled with its message", async () => {
    const response = await run("/broken");

    expect(response.status).toBe(500);
    expect(logged.error).toHaveLength(1);
    expect(logged.error[0]).toMatchObject({
      event: "error.unhandled",
      path: "/broken",
      error: { name: "Error", message: "the database fell over" },
    });
  });

  it("sorts a response by its status", () => {
    reportError(new Response(null, { status: 404, statusText: "Not Found" }));
    reportError(new Response(null, { status: 403, statusText: "Forbidden" }));
    reportError(new Response(null, { status: 503, statusText: "Service Unavailable" }));

    expect(events(logged.info)).toEqual(["http.not_found"]);
    expect(events(logged.warn)).toEqual(["http.client_error"]);
    expect(logged.error).toHaveLength(1);
    expect(logged.error[0]).toMatchObject({
      event: "error.unhandled",
      error: { status: 503, message: "503 Service Unavailable" },
    });
  });
});
