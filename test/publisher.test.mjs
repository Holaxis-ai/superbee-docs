import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { github, repositoryId } from "../publisher/github.mjs";
import { advance, observe } from "../publisher/revisions.mjs";

const initial = () => ({ target: 5, published: 5, prepared: -1, failures: 0, quietUntil: 0 });

test("duplicate signals do not defer a burst, and the verified export can cover intervening saves", async () => {
  const state = initial();
  const starts = [];
  const client = { start: async p => starts.push(p), result: async () => "running" };
  observe(state, 6, 0);
  observe(state, 7, 50_000);
  observe(state, 6, 60_000);
  observe(state, 7, 120_000);
  await advance(state, false, client, 120_000);
  assert.deepEqual(starts, []);
  await advance(state, false, client, 140_000);
  assert.equal(state.published, 5);
  observe(state, 8, 150_000);
  await advance(state, false, client, 270_000);
  assert.deepEqual(starts, [false]);
  client.result = async () => 8;
  await advance(state, false, client, 280_000);
  assert.equal(state.published, 8);
  assert.deepEqual(starts, [false]);
});

test("preparation never counts as publication, failed or stale work needs fresh authority", async () => {
  const state = initial();
  const starts = [];
  const client = { start: async p => starts.push(p), result: async () => "prepared" };
  observe(state, 5, 0);
  await advance(state, true, client, 0);
  await advance(state, true, client, 1);
  assert.equal(state.prepared, 5);
  observe(state, 6, 10_000);
  await advance(state, false, client, 105_000);
  client.result = async () => "failed";
  await assert.rejects(advance(state, false, client, 160_000));
  assert.equal(state.published, 5);
  await advance(state, false, client, 360_000);
  assert.deepEqual(starts, [true, false]);
  observe(state, 7, 370_000);
  await advance(state, false, client, 465_000);
  client.result = async () => 6;
  await assert.rejects(advance(state, false, client, 530_000));
  assert.equal(state.published, 5);
  observe(state, 7, 770_000);
  await advance(state, false, client, 780_000);
  client.result = async () => 7;
  await advance(state, false, client, 790_000);
  assert.equal(state.published, 7);
});

test("the private publisher scopes installation authority, dispatches only main, and checks the exact completed run", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const env = { GITHUB_APP_KEY: privateKey, GITHUB_APP_ID: "42", GITHUB_INSTALLATION_ID: "36" };
  const repository = { id: Number(repositoryId) };
  const run = { id: 3, repository, head_repository: repository, path: ".github/workflows/verify-production.yml",
    head_branch: "main", event: "workflow_dispatch", status: "completed", conclusion: "success", run_attempt: 2 };
  const jobs = [{ name: "Reconcile Docs revision 24", conclusion: "success" }];
  const calls = [];
  let deleted = false;
  const client = await github(env, async (url, init) => {
    assert.equal(init.redirect, "manual");
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === "/app/installations/36/access_tokens") {
      assert.deepEqual(JSON.parse(init.body), { repository_ids: [Number(repositoryId)], permissions: { actions: "write" } });
      return Response.json({ token: "synthetic" });
    }
    assert.equal(init.headers.Authorization, "Bearer synthetic");
    switch (path) {
      case "/repos/Holaxis-ai/superbee-docs/actions/workflows/verify-production.yml/dispatches":
        assert.deepEqual(JSON.parse(init.body), { ref: "main", inputs: { publisher_request: "pilot", prepare_only: false } });
        return Response.json({ workflow_run_id: 3 });
      case "/repos/Holaxis-ai/superbee-docs/actions/runs/3": return deleted ? new Response(null, { status: 404 }) : Response.json(run);
      case "/repos/Holaxis-ai/superbee-docs/actions/runs/3/attempts/2/jobs": return Response.json({ jobs });
      default: assert.fail(path);
    }
  });
  assert.equal(await client.start(false, "pilot"), 3);
  assert.equal(await client.result(3, false), 24);
  jobs[0].conclusion = "skipped";
  assert.equal(await client.result(3, false), "failed");
  run.head_branch = "untrusted";
  await assert.rejects(client.result(3, false));
  deleted = true;
  const state = { ...initial(), target: 24, run: { id: 3, target: 24, prepare: false } };
  await assert.rejects(advance(state, false, client, 10), /No publication proof/);
  assert.equal(state.run, undefined);
  assert.equal(state.published, 5);
  assert.equal(calls.filter(path => path.endsWith("/dispatches")).length, 1);
});

test("a lost dispatch response is recovered after restart without a second start", async () => {
  const state = initial();
  let saved;
  const client = {
    start: async () => { throw new Error("lost response"); },
    find: async request => request === state.pending.request ? 42 : undefined,
    result: async id => id === 42 ? 6 : "failed",
  };
  observe(state, 6, 0);
  await assert.rejects(advance(state, false, client, 90_000, s => { saved = structuredClone(s); }), /lost response/);
  observe(saved, 6, 400_000);
  await advance(saved, false, client, 400_000);
  assert.equal(saved.run.id, 42);
  await advance(saved, false, client, 460_000);
  assert.equal(saved.published, 6);
});
