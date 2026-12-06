import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { execFileSync } from "node:child_process";

import { defineConfig } from "vite";

// APP_URL in wrangler.jsonc is http://localhost:5173, and Better Auth only accepts requests from that origin, so
// dev and preview must not drift to another port when 5173 is busy.
const PORT = 5173;

/** The commit being built, reported by /healthz so a deploy of stale code shows. */
function buildCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

export default defineConfig({
  plugins: [cloudflare({ viteEnvironment: { name: "ssr" } }), tailwindcss(), reactRouter()],
  resolve: {
    tsconfigPaths: true,
  },
  server: { port: PORT, strictPort: true },
  preview: { port: PORT, strictPort: true },
  define: { "import.meta.env.APP_COMMIT": JSON.stringify(buildCommit()) },
});
