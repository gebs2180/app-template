/**
 * Renders HTML documents. Based on React Router's default web entry, plus:
 * - a per-request CSP nonce, passed to React Router's scripts and to the Content-Security-Policy header;
 * - `handleError`, which reports server errors and logs 4xx route responses (see observability.server.ts).
 */
import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";
import { ServerRouter, type EntryContext, type HandleErrorFunction, type RouterContextProvider } from "react-router";

import { getApp } from "./lib/app-context.server";
import { reportError } from "./lib/observability.server";
import { createNonce, documentCsp } from "./lib/security-headers.server";

export const streamTimeout = 5_000;

export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
  loadContext: RouterContextProvider,
) {
  const nonce = createNonce();
  responseHeaders.set(
    "Content-Security-Policy",
    documentCsp({
      nonce,
      isDev: import.meta.env.DEV,
      isHttps: new URL(request.url).protocol === "https:",
      turnstile: getApp(loadContext).config.turnstile !== undefined,
    }),
  );

  // https://httpwg.org/specs/rfc9110.html#HEAD
  if (request.method.toUpperCase() === "HEAD") {
    return new Response(null, { status: responseStatusCode, headers: responseHeaders });
  }

  let shellRendered = false;
  const userAgent = request.headers.get("user-agent");

  const body = await renderToReadableStream(<ServerRouter context={routerContext} url={request.url} nonce={nonce} />, {
    nonce,
    signal: AbortSignal.timeout(streamTimeout + 1000),
    onError(error: unknown) {
      responseStatusCode = 500;
      // Errors during the initial shell reject and reach handleError; only log errors from inside the stream.
      if (shellRendered) reportError(error, { phase: "render" });
    },
  });
  shellRendered = true;

  // Bots and SPA-mode renders wait for all content so they get complete HTML.
  if ((userAgent && isbot(userAgent)) || routerContext.isSpaMode) {
    await body.allReady;
  }

  responseHeaders.set("Content-Type", "text/html; charset=utf-8");
  return new Response(body, { headers: responseHeaders, status: responseStatusCode });
}

export const handleError: HandleErrorFunction = (error, { request }) => {
  // Aborted requests (the user navigated away) are not errors.
  if (request.signal.aborted) return;
  // The log context from workers/handler.ts adds the method and a token-free path.
  reportError(error, { phase: "loader-action-render" });
};
