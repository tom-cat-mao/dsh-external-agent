/**
 * Scaffold stub — replaced by C1's full port of pi-external-agent src/hub/tools.ts.
 * Contract exports consumed by other parallel modules:
 * - `getToolSpecs()` returns the 7 pi-style HubToolSpec definitions in EXTERNAL_AGENT_TOOL_NAMES order.
 */

import type { HubToolSpec } from "./host-types.ts";

export function getToolSpecs(): HubToolSpec[] {
	return [];
}
