import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// APP_URL in wrangler.jsonc is http://localhost:5173, and Better Auth only accepts requests from that origin, so
// dev and preview must not drift to another port when 5173 is busy.
const PORT = 5173;

export default defineConfig({
  plugins: [cloudflare({ viteEnvironment: { name: "ssr" } }), tailwindcss(), reactRouter()],
  resolve: {
    tsconfigPaths: true,
  },
  server: { port: PORT, strictPort: true },
  preview: { port: PORT, strictPort: true },
});
