/**
 * The fixed seed for the property tests in this folder (`*.property.test.ts`): see test/node/property-seed.ts.
 * vitest.config.ts passes FAST_CHECK_SEED and FAST_CHECK_PATH into the Workers runtime as bindings.
 */
import { env } from "cloudflare:workers";

import { propertyRunFrom } from "../node/property-seed";

export { PROPERTY_TIMEOUT_MS } from "../node/property-seed";

/** Parameters for `fc.assert`: `fc.assert(property, propertyRun(50))` runs 50 cases from the fixed seed. */
export const propertyRun = propertyRunFrom(env as unknown as { FAST_CHECK_SEED?: string; FAST_CHECK_PATH?: string });
