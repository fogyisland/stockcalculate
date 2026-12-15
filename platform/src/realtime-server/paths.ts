/**
 * Paths exposed under the unified app port (default 9001).
 *
 * All browser-facing services share the same origin as Next.js; realtime is
 * mounted under virtual directories instead of a dedicated port.
 */
export const REALTIME_WS_PATH = "/realtime/ws";
export const REALTIME_SNAPSHOT_PATH = "/realtime/bridge/snapshot";
export const REALTIME_HEALTH_PATH = "/realtime/bridge/healthz";
