import { createSign } from "node:crypto";
import { Buffer } from "node:buffer";

export const repositoryId = "1349797123";
export const workflow = "verify-production.yml";
const repo = "/repos/Holaxis-ai/superbee-docs";
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

// One installation and repository. Neither URLs nor refs come from a wake.
export async function github(env, send = fetch) {
  const now = Math.floor(Date.now() / 1000);
  const jwt = encode({ alg: "RS256", typ: "JWT" }) + "." +
    encode({ iss: env.GITHUB_APP_ID, iat: now - 60, exp: now + 300 });
  const signature = createSign("RSA-SHA256").update(jwt).sign(env.GITHUB_APP_KEY, "base64url");
  async function api(auth, path, body) {
    const response = await send("https://api.github.com" + path, {
      method: body ? "POST" : "GET", redirect: "manual", signal: AbortSignal.timeout(6000),
      headers: { "User-Agent": "Superbee-Docs-Publisher", Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2026-03-10", Authorization: "Bearer " + auth,
        "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if ([404, 410].includes(response.status) && path.startsWith(repo + "/actions/runs/")) return null;
    if (!response.ok) throw new Error("GitHub request refused");
    return response.json();
  }
  if (!/^[1-9]\d*$/.test(env.GITHUB_INSTALLATION_ID)) throw new Error("Invalid installation");
  const { token } = await api(jwt + "." + signature,
    "/app/installations/" + env.GITHUB_INSTALLATION_ID + "/access_tokens",
    { repository_ids: [Number(repositoryId)], permissions: { actions: "write" } });
  if (!token) throw new Error("No installation token");
  const call = (path, body) => api(token, repo + "/actions/" + path, body);
  return {
    async find(request) {
      const { workflow_runs } = await call("workflows/" + workflow + "/runs?branch=main&event=workflow_dispatch&per_page=100");
      return workflow_runs.find(run => run.display_title === "Docs publication " + request)?.id;
    },
    async start(prepare, request) {
      const { workflow_run_id: id } = await call("workflows/" + workflow + "/dispatches",
        { ref: "main", inputs: { publisher_request: request, prepare_only: prepare } });
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Unconfirmed dispatch");
      return id;
    },
    async result(id, prepare) {
      const run = await call("runs/" + id);
      if (!run) return "failed";
      if (run.id !== id || run.repository?.id !== Number(repositoryId) || run.head_repository?.id !== Number(repositoryId)
        || run.path !== ".github/workflows/" + workflow || run.head_branch !== "main" || run.event !== "workflow_dispatch")
        throw new Error("Unexpected workflow");
      if (run.status !== "completed") return "running";
      if (run.conclusion !== "success") return "failed";
      const attempt = await call("runs/" + id + "/attempts/" + run.run_attempt + "/jobs");
      if (!attempt) return "failed";
      const passed = attempt.jobs.filter(job => job.conclusion === "success");
      if (prepare) return passed.some(job => job.name === "acquire / hosted workload") ? "prepared" : "failed";
      const proofs = passed.map(job => /^Reconcile Docs revision (\d+)$/.exec(job.name)).filter(Boolean);
      const revision = Number(proofs[0]?.[1]);
      return proofs.length === 1 && Number.isSafeInteger(revision) ? revision : "failed";
    },
  };
}
