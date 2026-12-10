declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    FLEET_RUNNER: DurableObjectNamespace;
    GATEWAY_BASE_URL?: string;
    GATEWAY_TOKEN?: string;
    GATEWAY_TIMEOUT_MS?: string;
    INTEGRATION_CLIENTS?: string;
  }
}
