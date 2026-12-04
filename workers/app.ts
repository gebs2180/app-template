/**
 * Worker entry point: the React Router server build behind the fetch handler in ./handler.ts.
 *
 * Sentry goes here when the app gets a DSN: see app/lib/observability.server.ts.
 */
import { createRequestHandler } from "react-router";

import { createFetchHandler } from "./handler";

const requestHandler = createRequestHandler(() => import("virtual:react-router/server-build"), import.meta.env.MODE);

export default {
  fetch: createFetchHandler(requestHandler),
} satisfies ExportedHandler<Env>;
