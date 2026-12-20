/**
 * The build for the end-to-end run only (`npm run e2e`): the same app as vite.config.ts, with the test-only Worker
 * entry e2e/harness/worker.ts in place of workers/app.ts. `npm run build` and the deploy scripts use vite.config.ts
 * and never this file.
 */
import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

import { assertLocalBuild } from "./e2e/harness/local-only.ts";

// The test-only entry is for local runs alone: refuse a build for preview or production.
assertLocalBuild(process.env);

export default defineConfig({
  plugins: [
    cloudflare({ viteEnvironment: { name: "ssr" }, config: { main: "./e2e/harness/worker.ts" } }),
    tailwindcss(),
    reactRouter(),
  ],
  resolve: { tsconfigPaths: true },
  define: { "import.meta.env.APP_COMMIT": JSON.stringify("e2e") },
});
