/**
 * Worker entry point: the React Router server build behind the fetch handler in ./handler.ts, and the Cron Triggers'
 * handler in ./scheduled.ts. Both run inside Sentry only when the Worker has a SENTRY_DSN secret
 * (app/lib/sentry.server.ts); without one they run as they are.
 */
import { createRequestHandler } from "react-router";

import { withOptionalSentry } from "../app/lib/sentry.server";
import { createFetchHandler } from "./handler";
import { scheduled } from "./scheduled";

const requestHandler = createRequestHandler(() => import("virtual:react-router/server-build"), import.meta.env.MODE);

export default withOptionalSentry({
  fetch: createFetchHandler(requestHandler),
  scheduled,
}) satisfies ExportedHandler<Env>;
