import { useEffect, useRef, useState } from "react";

interface TurnstileApi {
  render: (
    element: HTMLElement,
    options: {
      sitekey: string;
      theme: "auto";
      size: "flexible";
      callback: () => void;
      "error-callback": () => void;
    },
  ) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** How long the check may take to appear before the form says it is stuck. */
const LOAD_TIMEOUT_MS = 10_000;

function loadScript(onLoad: () => void, onError: () => void): () => void {
  let script = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT_SRC}"]`);
  if (!script) {
    script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    // A script tag that failed never loads again: take it out, even if the form has gone by then, so the next visit
    // to the page makes a new one.
    script.addEventListener("error", (event) => (event.currentTarget as HTMLScriptElement).remove());
    document.head.appendChild(script);
  }
  const tag = script;
  tag.addEventListener("load", onLoad);
  tag.addEventListener("error", onError);
  return () => {
    tag.removeEventListener("load", onLoad);
    tag.removeEventListener("error", onError);
  };
}

/**
 * Cloudflare's spam check. It adds a hidden `cf-turnstile-response` field to the surrounding form. A token works
 * once, so pass a new `attempt` value after each submission to get a fresh one. When the check can't load (an ad
 * blocker, a bad connection), it says so: the form can't be sent without it.
 */
export function Turnstile({ siteKey, attempt }: { siteKey: string; attempt: unknown }) {
  const container = useRef<HTMLDivElement>(null);
  const widget = useRef<string>(null);
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setStuck(true), LOAD_TIMEOUT_MS);
    const fail = () => {
      clearTimeout(timer);
      setStuck(true);
    };
    const render = () => {
      if (!container.current || !window.turnstile || widget.current) return;
      clearTimeout(timer);
      setStuck(false);
      widget.current = window.turnstile.render(container.current, {
        sitekey: siteKey,
        theme: "auto",
        size: "flexible",
        callback: () => setStuck(false),
        "error-callback": fail,
      });
    };
    let stopListening: (() => void) | undefined;
    if (window.turnstile) render();
    else stopListening = loadScript(render, fail);
    return () => {
      clearTimeout(timer);
      stopListening?.();
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = null;
    };
  }, [siteKey]);

  useEffect(() => {
    if (widget.current) window.turnstile?.reset(widget.current);
  }, [attempt]);

  return (
    <div className="min-h-[65px]">
      <div ref={container} />
      <div role="status">
        {stuck ? (
          <p className="text-sm text-destructive">
            The spam check couldn&apos;t load, so the form can&apos;t be sent yet. Check your connection, turn off any
            ad blocker for this page, then reload it.
          </p>
        ) : null}
      </div>
      <noscript>
        <p className="text-sm text-muted-foreground">Turn on JavaScript to pass the spam check and join.</p>
      </noscript>
    </div>
  );
}
