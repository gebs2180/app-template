import { type RouteConfig, index, route } from "@react-router/dev/routes";

/**
 * Route table. Pages that need a signed-in user call `requireUser` in their loader AND action (see auth.server.ts);
 * test/workers/auth-guards.test.ts lists them, so add new protected pages there too.
 */
export default [
  index("routes/home.tsx"),

  // Auth pages
  route("sign-up", "routes/sign-up.tsx"),
  route("sign-in", "routes/sign-in.tsx"),
  route("forgot-password", "routes/forgot-password.tsx"),
  route("reset-password", "routes/reset-password.tsx"),
  route("verify-email", "routes/verify-email.tsx"),

  // Signed-in pages
  route("dashboard", "routes/dashboard.tsx"),
  route("checkout/success", "routes/checkout-success.tsx"),

  // Resource routes (no UI)
  route("api/auth/*", "routes/api.auth.ts"),
  route("api/stripe/webhook", "routes/api.stripe-webhook.ts"),
  route("healthz", "routes/healthz.ts"),
] satisfies RouteConfig;
