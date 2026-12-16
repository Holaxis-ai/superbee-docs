import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createBundlePublisherV1 } from "@superbee/portal/release-ticker/v1";
import { installationToken, repositoryId } from "../publisher/github.mjs";
import { docsStorage, publication } from "../publisher/revisions.mjs";

test("Docs requests Actions access only for its repository and distinguishes acquisition from publication", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const env = { GITHUB_APP_KEY: privateKey, GITHUB_APP_ID: "42", GITHUB_INSTALLATION_ID: "36" };
  const token = await installationToken(env, async (url, init) => {
    assert.equal(init.redirect, "manual");
    assert.equal(url, "https://api.github.com/app/installations/36/access_tokens");
    assert.deepEqual(JSON.parse(init.body), { repository_ids: [Number(repositoryId)], permissions: { actions: "write" } });
    return Response.json({ token: "synthetic" });
  });
  assert.equal(token, "synthetic");
  const jobs = [{ name: "acquire / hosted workload" }];
  assert.deepEqual(publication.proof(jobs, "prepare", [7]), [7]);
  assert.equal(publication.proof(jobs, "publish", [7]), undefined);
  const proof = { name: "Reconcile Docs revision 24" };
  assert.deepEqual(publication.proof([proof], "publish"), [24]);
  assert.equal(publication.proof([proof, proof], "publish"), undefined);
});

test("resume a pre-upgrade request and preserve rollback state for the next dispatch", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const stored = {
    state: { target: 6, published: 5, prepared: -1, observed: 10, quietUntil: 0, failures: 0,
      pending: { request: "pilot", target: 6, prepare: false } },
    async get() { return structuredClone(this.state); },
    async put(_, s) { this.state = structuredClone(s); },
    async setAlarm(at) { this.at = at; },
  };
  const progress = docsStorage(stored, 5);
  const repository = { id: Number(repositoryId) };
  const run = { id: 3, display_title: "Docs publication pilot", repository, head_repository: repository,
    path: ".github/workflows/verify-production.yml", head_branch: "main", event: "workflow_dispatch",
    status: "completed", conclusion: "success", run_attempt: 2 };
  const starts = [];
  const publisher = createBundlePublisherV1(publication, async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/verify-production.yml/runs")) return Response.json({ workflow_runs: [run] });
    if (path.endsWith("/runs/3")) return Response.json(run);
    if (path.endsWith("/attempts/2/jobs")) return Response.json({ total_count: 1, jobs: [
      { name: "Reconcile Docs revision 7", conclusion: "success" }] });
    starts.push([path, JSON.parse(options.body)]);
    return Response.json({ workflow_run_id: 4 });
  });
  const alarm = () => publisher.alarm(progress, "publish", () => "token");
  await alarm();
  assert.deepEqual(stored.state.run, { request: "pilot", target: 6, prepare: false, id: 3 });
  t.mock.timers.setTime(stored.at);
  await alarm();
  assert.equal(stored.state.published, 7);
  await publisher.observe(progress, "publish", [7]);
  await publisher.observe(progress, "publish", [8]);
  t.mock.timers.setTime(stored.at);
  await alarm();
  assert.deepEqual(starts, [["/repos/Holaxis-ai/superbee-docs/actions/workflows/verify-production.yml/dispatches",
    { ref: "main", inputs: { prepare_only: false, publisher_request: stored.state.run.request } }]]);
  assert.equal(stored.state.published, 7);
  assert.equal(stored.state.run.target, 8);
});
