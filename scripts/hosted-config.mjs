// Both jobs use the same fixed bearer destination. Ask runs without installing dependencies.
export const GATEWAY = "https://mcp.getsuperbee.com";

export const HOSTED_CONTENT = Object.freeze({
  /** The hosted bundle, qualified by its workspace (one reference for a person and a workload). */
  bundle: "holaxis-sites/superbee-docs",
  workspace: "holaxis-sites",
  bundleId: "superbee-docs",
  /**
   * The production gateway: a person's session targets it, and it is the only origin a workload
   * bearer is ever sent to. Never read from the environment; SUPERBEE_HOST must name this same one.
   */
  gateway: GATEWAY,
  /** The hosted sync route family on the gateway. */
  syncPrefix: "/sync/v1",
  /** Reserved top-level content paths: assistant policy is Git-owned, never hosted. */
  configPaths: Object.freeze(["assistant"]),
});
