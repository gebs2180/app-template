import { useEffect, useRef } from "react";

interface TurnstileApi {
  render: (element: HTMLElement, options: { sitekey: string; theme: "auto"; size: "flexible" }) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

function loadScript(onLoad: () => void): () => void {
  let script = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT_SRC}"]`);
  if (!script) {
    script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    document.head.appendChild(script);
  }
  script.addEventListener("load", onLoad);
  return () => script.removeEventListener("load", onLoad);
}

/**
 * Cloudflare's spam check. It adds a hidden `cf-turnstile-response` field to the surrounding form. A token works
 * once, so pass a new `attempt` value after each submission to get a fresh one.
 */
export function Turnstile({ siteKey, attempt }: { siteKey: string; attempt: unknown }) {
  const container = useRef<HTMLDivElement>(null);
  const widget = useRef<string>(null);

  useEffect(() => {
    const render = () => {
      if (!container.current || !window.turnstile || widget.current) return;
      widget.current = window.turnstile.render(container.current, {
        sitekey: siteKey,
        theme: "auto",
        size: "flexible",
      });
    };
    let stopListening: (() => void) | undefined;
    if (window.turnstile) render();
    else stopListening = loadScript(render);
    return () => {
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
      <noscript>
        <p className="text-sm text-muted-foreground">Turn on JavaScript to pass the spam check and join.</p>
      </noscript>
    </div>
  );
}
