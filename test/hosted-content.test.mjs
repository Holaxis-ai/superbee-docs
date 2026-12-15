import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

import { HostedCarrierError } from "@superbee/core/hosted-client";
import { ExportArchiveError, HostedExportError } from "@superbee/core/hosted-client/node";

import {
  BASELINE_PATH,
  BUNDLE_PATH,
  HOSTED_CONTENT,
  checkCounts,
  checkExport,
  checkExportPaths,
  checkReceipt,
  compareTrees,
  exportHosted,
  exportPath,
  exportReceipt,
  exportThroughCli,
  libraryFailure,
  listFiles,
  materialize,
  materializeSnapshot,
  selectSnapshot,
  RECEIPT_SCHEMA,
  readFreshnessBaseline,
  treeDigest,
  withFreshnessBaseline,
} from "../scripts/hosted-content.mjs";
import { exportArchive, exportHost, exportPages } from "./hosted-export-fixture.mjs";

async function folder(files) {
  const root = await mkdtemp(path.join(tmpdir(), "superbee-docs-hosted-test-"));
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), text);
  }
  return root;
}

test("materialize makes a reader folder exactly the hosted export", async () => {
  const exported = await folder({ "index.md": "i", "guides/a.md": "hosted a", "visuals/x.svg": "<svg/>" });
  const bundle = await folder({
    "index.md": "old",
    "guides/a.md": "git a",
    "guides/stale.md": "removed on the host",
  });
  try {
    const placed = await materialize({ from: exported, bundleDir: bundle });
    assert.deepEqual(await listFiles(bundle), [
      "guides/a.md", "index.md", "visuals/x.svg",
    ]);
    assert.equal(await readFile(path.join(bundle, "guides/a.md"), "utf8"), "hosted a");
    assert.equal(placed.files, 3);
    assert.equal(placed.treeDigest, await treeDigest(exported, await listFiles(exported)));
    assert.deepEqual(await compareTrees(bundle, exported), { identical: 3, differ: [], onlyLeft: [], onlyRight: [] });
  } finally {
    await rm(exported, { recursive: true, force: true });
    await rm(bundle, { recursive: true, force: true });
  }
});

test("materialize refuses an export that carries configuration, dot entries, links or no index", async () => {
  const cases = [
    [{ "index.md": "i", "assistant/instructions.md": "x" }, /assistant\/ is configuration/],
    [{ "index.md": "i", ".superbee/checkout.json": "{}" }, /dot entry/],
    [{ "guides/a.md": "a" }, /no root index\.md/],
  ];
  for (const [files, message] of cases) {
    const exported = await folder(files);
    const bundle = await folder({ "index.md": "keep" });
    try {
      await assert.rejects(materialize({ from: exported, bundleDir: bundle }), message);
      assert.equal(await readFile(path.join(bundle, "index.md"), "utf8"), "keep", "refused before touching the bundle");
    } finally {
      await rm(exported, { recursive: true, force: true });
      await rm(bundle, { recursive: true, force: true });
    }
  }
  const exported = await folder({ "index.md": "i" });
  const bundle = await folder({ "index.md": "keep" });
  try {
    await symlink("/etc/hosts", path.join(exported, "hosts.md"));
    await assert.rejects(materialize({ from: exported, bundleDir: bundle }), /symbolic link/);
  } finally {
    await rm(exported, { recursive: true, force: true });
    await rm(bundle, { recursive: true, force: true });
  }
});

test("without a bearer, export runs the pinned CLI with the person's session and checks its receipt", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("no request without a bearer"));
  const calls = [];
  const ok = { export: "created", bundle_id: "superbee-docs", host: HOSTED_CONTENT.gateway, revision: 3, documents: 2, reserved: 1, blobs: 0, bytes: 9, root_index: true };
  const fake = (answer, status = 0) => (command, args, options) => {
    calls.push({ command, args, env: options.env });
    return { status, stdout: JSON.stringify(answer), stderr: "" };
  };
  assert.equal(exportPath({}), "cli");
  assert.equal(exportPath({ SUPERBEE_ACCESS_TOKEN: "" }), "cli");
  // A blank bearer is absent: the CLI runs, and sees no SUPERBEE_ACCESS_TOKEN at all.
  for (const blank of [" ", "  \t\n "]) {
    assert.equal(exportPath({ SUPERBEE_ACCESS_TOKEN: blank }), "cli");
    const env = { SUPERBEE_ACCESS_TOKEN: blank, SUPERBEE_HOST: "https://elsewhere.example", HOME: "/h" };
    assert.deepEqual(await exportHosted({ to: "/x", env, run: fake(ok) }), ok);
    assert.deepEqual(calls.at(-1).env, { SUPERBEE_HOST: "https://elsewhere.example", HOME: "/h" });
  }
  assert.deepEqual(await exportHosted({ to: "/x", env: {}, run: fake(ok) }), ok);
  assert.deepEqual(calls.at(-1).args.slice(1), ["export", HOSTED_CONTENT.bundle, "--host", HOSTED_CONTENT.gateway, "--to", "/x", "--json"]);
  assert.match(calls.at(-1).args[0], /node_modules\/superbee\/dist\/superbee\.mjs$/u);
  // The override replaces the CLI only on this path.
  await exportHosted({ to: "/x", env: { HOSTED_CONTENT_SUPERBEE: "/local/superbee.mjs" }, run: fake(ok) });
  assert.equal(calls.at(-1).args[0], "/local/superbee.mjs");
  await assert.rejects(exportHosted({ to: "/x", env: {}, run: fake({ ...ok, bundle_id: "other" }) }), /no export of superbee-docs/);
  await assert.rejects(exportHosted({ to: "/x", env: {}, run: fake({ ...ok, documents: 0 }) }), /no documents/);
  await assert.rejects(exportHosted({ to: "/x", env: {}, run: fake({ error: { message: "denied" } }, 4) }), /exit 4\): denied/);
  await assert.rejects(exportHosted({ to: "/x", env: {}, run: fake({ ...ok, root_index: false }) }), /no root index/);
  await assert.rejects(exportHosted({ to: "/x", env: {}, run: fake({ ...ok, host: "https://elsewhere" }) }), /not https:\/\/mcp/);
  await assert.rejects(exportHosted({ to: "", env: {}, run: fake(ok) }), /needs --to/);
  checkCounts(ok, ["a", "b", "index.md"]);
  assert.throws(() => checkCounts(ok, ["a", "index.md"]), /holds 2 files, but its receipt counts 3/);
});

test("the library path's receipt invariants refuse what the CLI path's refuse", () => {
  const ok = { export: "created", bundle_id: "superbee-docs", host: HOSTED_CONTENT.gateway, revision: 3, documents: 2, reserved: 1, blobs: 0, bytes: 9, root_index: true };
  assert.equal(checkReceipt(ok), ok);
  for (const [change, message] of [
    [{ bundle_id: "other" }, /no export of superbee-docs/],
    [{ export: undefined }, /no export of superbee-docs/],
    [{ documents: 0 }, /no documents/],
    [{ root_index: false }, /no root index/],
    [{ reserved: 0 }, /no root index/],
    [{ revision: -1 }, /no revision/],
    [{ bytes: 1.5 }, /no bytes/],
    [{ host: "https://elsewhere" }, /not https:\/\/mcp/],
  ]) assert.throws(() => checkReceipt({ ...ok, ...change }), message, JSON.stringify(change));
  assert.equal(HOSTED_CONTENT.bundle, `${HOSTED_CONTENT.workspace}/${HOSTED_CONTENT.bundleId}`);
});

const snapshot = (documents) => ({ manifest: { documents } });
const V = (n) => `sha256:${String(n).repeat(64)}`;

test("the freshness baseline fills only documents with no clock whose bytes are unchanged, in Git's order", () => {
  const baseline = new Map([
    ["a", { documentId: "a", sourceVersion: V(1), committedAt: "2026-08-01T00:00:00.000Z" }],
    ["b", { documentId: "b", sourceVersion: V(2), committedAt: "2026-08-02T00:00:00.000Z" }],
    ["c", { documentId: "c", sourceVersion: V(3), committedAt: "2026-08-03T00:00:00.000Z" }],
    ["d", { documentId: "d", sourceVersion: V(4), committedAt: "2026-08-04T00:00:00.000Z" }],
  ]);
  const docs = snapshot([
    { id: "a", version: V(1), frontmatter: { type: "Guide" } },
    { id: "b", version: V(9), frontmatter: { type: "Guide" } },
    { id: "c", version: V(3), frontmatter: { generated: { by: "x", at: "bad" } } },
    { id: "d", version: V(4), frontmatter: { timestamp: "2026-09-01" } },
    { id: "e", version: V(5), frontmatter: {} },
  ]);
  const git = [{ documentId: "e", sourceVersion: V(5), updatedAt: "2026-09-09T00:00:00.000Z" }];
  const facts = withFreshnessBaseline({ facts: git, baseline, snapshot: docs, documentIds: ["e", "d", "c", "b", "a"] });
  assert.deepEqual(facts.map((fact) => [fact.documentId, fact.updatedAt]), [
    ["a", "2026-08-01T00:00:00.000Z"],
    ["e", "2026-09-09T00:00:00.000Z"],
  ]);
  const unchanged = withFreshnessBaseline({ facts: git, baseline: new Map(), snapshot: docs, documentIds: ["e"] });
  assert.deepEqual(unchanged, git);
});

test("the committed freshness baseline is well formed and names the hosted bundle", async () => {
  const rows = await readFreshnessBaseline(BASELINE_PATH);
  assert.ok(rows.size > 100);
  for (const id of rows.keys()) assert.ok(!id.startsWith("assistant/"), `${id} is configuration, not hosted content`);
  const bad = await folder({ "b.json": JSON.stringify({ schema: "x", bundle: HOSTED_CONTENT.bundle, documents: [] }) });
  try {
    await assert.rejects(readFreshnessBaseline(path.join(bad, "b.json")), /not a freshness baseline/);
    assert.equal((await readFreshnessBaseline(path.join(bad, "absent.json"))).size, 0);
  } finally {
    await rm(bad, { recursive: true, force: true });
  }
});

function workflowJobs(workflow) {
  const body = workflow.slice(workflow.indexOf("\njobs:\n"));
  return Object.fromEntries(body.split(/\n(?=  [a-z-]+:\n)/u).slice(1).map((block) => [block.match(/^  ([a-z-]+):/u)[1], block]));
}
function literalStep(workflow, name) {
  const lines = workflow.slice(workflow.indexOf(`      - name: ${name}\n`)).split("\n");
  const start = lines.findIndex((line) => line === "        run: |");
  assert.ok(start >= 0, name);
  const result = [];
  for (const line of lines.slice(start + 1)) {
    if (line && !line.startsWith("          ")) break;
    result.push(line.slice(10));
  }
  return result.join("\n");
}

test("one fixed environment-bound leaf acquires the complete Read and Site profile for both operations", async () => {
  const workflow = await readFile(".github/workflows/verify-production.yml", "utf8");
  const leaf = await readFile(".github/workflows/hosted-workload.yml", "utf8"), jobs = workflowJobs(workflow);
  assert.deepEqual(Object.keys(jobs), ["redispatch", "acquire", "build", "reconcile", "ask-source"]);
  for (const [id, mode] of [["acquire", "export"], ["ask-source", "ask-source"]]) {
    assert.match(jobs[id], /uses: \.\/\.github\/workflows\/hosted-workload\.yml/u);
    assert.match(jobs[id], new RegExp(`mode: ${mode}\\n`, "u"));
    assert.match(jobs[id], /id-token: write/u);
    assert.doesNotMatch(jobs[id], /runs-on:|steps:|DOCS_HOSTED_APP_ID/u);
  }
  assert.match(workflow, /^  queue: max$/mu, "a publisher wake must preserve pending manual releases");
  assert.match(jobs.acquire, /!inputs\.publisher_request \|\| inputs\.prepare_only \|\| vars\.DOCS_AUTO_PUBLISH == 'true'/u);
  assert.match(jobs.build, /!inputs\.prepare_only/u);
  assert.match(jobs.reconcile, /needs\.build\.result == 'success'/u);
  assert.match(jobs.acquire, /github\.event_name != 'push'/u);
  assert.match(jobs["ask-source"], /vars\.DOCS_ASK_SOURCE_ENABLED == 'true'/u);
  assert.match(jobs["ask-source"], /github\.event_name == 'workflow_dispatch'/u);
  assert.match(jobs["ask-source"], /needs\.reconcile\.result == 'success'/u);
  assert.doesNotMatch(jobs["ask-source"], /secrets:/u);
  assert.match(leaf, /name: hosted workload\n/u);
  assert.match(leaf, /environment: holaxis-sites-docs\n/u);
  assert.match(leaf, /registry-url: "https:\/\/registry\.npmjs\.org"/u);
  assert.equal(leaf.match(/id-token: write/gu).length, 1);
  assert.match(leaf, /if: inputs\.mode == 'export'\n +run: npm ci --ignore-scripts/u);
  assert.equal(leaf.match(/NODE_AUTH_TOKEN: \$\{\{ secrets\.NPM_READ_TOKEN \}\}/gu).length, 1);
  assert.match(leaf, /NPM_CONFIG_USERCONFIG: \/dev\/null/u);
  assert.doesNotMatch(workflow + leaf, /secrets: inherit|DOCS_HOSTED_APP_ID/u);
  const intent = JSON.parse(await readFile("config/hosted-workload-request.json", "utf8"));
  assert.deepEqual(intent, { version: 1, displayName: "Superbee docs site publisher", events: ["schedule", "workflow_dispatch"], bundles: { "superbee-docs": "read" }, sites: ["superbee-docs"] });
  assert.equal(leaf.match(/workload exec --request-file config\/hosted-workload-request\.json/gu).length, 2);
  assert.equal(leaf.match(/--url https:\/\/holaxis-sites\.getsuperbee\.com --workspace holaxis-sites --host https:\/\/mcp\.getsuperbee\.com/gu).length, 2);
  assert.match(leaf, /name: superbee-docs-portal-\$\{\{ github\.sha \}\}/u);
  assert.doesNotMatch(leaf, /run-id:|artifact-id:|inputs\.(?:command|host|workspace|artifact|run|commit)/u);
  assert.ok(leaf.indexOf("Require the fixed caller") < leaf.indexOf("workload exec"));
  const names = (await readdir(".github/workflows")).filter((name) => !["verify-production.yml", "hosted-workload.yml"].includes(name));
  for (const name of names) assert.doesNotMatch(await readFile(path.join(".github/workflows", name), "utf8"), /id-token|DOCS_HOSTED_APP_ID/u, name);
});

test("the leaf refuses foreign callers and unknown modes before any workload exchange", async () => {
  const leaf = await readFile(".github/workflows/hosted-workload.yml", "utf8");
  const script = literalStep(leaf, "Require the fixed caller and finite operation before acquiring access");
  const valid = { GITHUB_REPOSITORY: "Holaxis-ai/superbee-docs", GITHUB_REF: "refs/heads/main", GITHUB_WORKFLOW_REF: "Holaxis-ai/superbee-docs/.github/workflows/verify-production.yml@refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch", WORKLOAD_MODE: "export", ASK_SOURCE_ENABLED: "true" };
  for (const change of [{}, { WORKLOAD_MODE: "ask-source" }, { GITHUB_EVENT_NAME: "schedule" }, { WORKLOAD_MODE: "unknown" }, { WORKLOAD_MODE: "export; echo injected" }, { GITHUB_REPOSITORY: "other/repo" }, { GITHUB_REF: "refs/heads/other" }, { GITHUB_WORKFLOW_REF: "Holaxis-ai/superbee-docs/.github/workflows/other.yml@refs/heads/main" }, { GITHUB_EVENT_NAME: "push" }, { WORKLOAD_MODE: "ask-source", GITHUB_EVENT_NAME: "schedule" }, { WORKLOAD_MODE: "ask-source", ASK_SOURCE_ENABLED: "false" }]) {
    const result = spawnSync("bash", ["-c", script], { env: { ...valid, ...change }, encoding: "utf8" });
    assert.equal(result.status === 0, Object.keys(change).length === 0 || Object.keys(change).length === 1 && ["ask-source", "schedule"].includes(Object.values(change)[0]), JSON.stringify(change));
  }
});

test("pending public workload admission cannot create an export or advertise its digest", async () => {
  const leaf = await readFile(".github/workflows/hosted-workload.yml", "utf8");
  const script = literalStep(leaf, "Export the hosted content, verified against the host's digest manifest");
  const root = await mkdtemp(path.join(tmpdir(), "docs-workload-pending-"));
  try {
    const cli = path.join(root, "superbee"), output = path.join(root, "output"), summary = path.join(root, "summary");
    await writeFile(cli, "#!/bin/sh\necho 'workload_approval_pending' >&2\nexit 2\n", { mode: 0o755 });
    await writeFile(output, ""); await writeFile(summary, "");
    const result = spawnSync("bash", ["-c", script], { env: { PATH: process.env.PATH, RUNNER_TEMP: root, DOCS_WORKLOAD_CLI: cli, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary }, encoding: "utf8" });
    assert.equal(result.status, 2); assert.equal(await readFile(output, "utf8"), ""); assert.equal(await readFile(summary, "utf8"), "");
    await assert.rejects(lstat(path.join(root, "hosted", "export")), { code: "ENOENT" });
    await assert.rejects(lstat(path.join(root, "hosted", "receipt.json")), { code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("materialize checks the handed-over digest and leaves the old folder whole when it refuses", async () => {
  const exported = await folder({ "index.md": "i", "guides/a.md": "hosted" });
  const bundle = await folder({ "index.md": "old", "assistant/instructions.md": "config" });
  try {
    for (const expectedDigest of ["", "sha256:abc", `sha256:${"0".repeat(64)}`]) {
      await assert.rejects(materialize({ from: exported, bundleDir: bundle, expectedDigest }), /does not match tree digest/);
    }
    assert.equal(await readFile(path.join(bundle, "index.md"), "utf8"), "old");
    const right = await treeDigest(exported, await listFiles(exported));
    await materialize({ from: exported, bundleDir: bundle, expectedDigest: right });
    assert.deepEqual(await listFiles(bundle), ["guides/a.md", "index.md"]);
    const siblings = (await readdir(path.dirname(bundle))).filter((name) => name.startsWith(`${path.basename(bundle)}.`));
    assert.deepEqual(siblings, [], "no staging or retired folder is left behind");
  } finally {
    await rm(exported, { recursive: true, force: true });
    await rm(bundle, { recursive: true, force: true });
  }
});

test("materialize cannot overwrite a bound or copied writer checkout", async () => {
  const exported = await folder({ "index.md": "i" });
  const bundle = await folder({ "index.md": "unsent edit", ".superbee/checkout.json": "{}" });
  try {
    await assert.rejects(materialize({ from: exported, bundleDir: bundle }), /writer checkout/);
    assert.equal(await readFile(path.join(bundle, "index.md"), "utf8"), "unsent edit");
  } finally { for (const dir of [exported, bundle]) await rm(dir, { recursive: true, force: true }); }
});

test("materialize refuses a linked bundle or configuration folder, a source inside it, and a differently cased config path", async () => {
  const exported = await folder({ "index.md": "i" });
  const victim = await folder({ "precious.txt": "keep" });
  const parent = await folder({});
  try {
    const linked = path.join(parent, "linked");
    await symlink(victim, linked);
    await assert.rejects(materialize({ from: exported, bundleDir: linked }), /not a folder/);
    assert.equal(await readFile(path.join(victim, "precious.txt"), "utf8"), "keep");

    const bundle = path.join(parent, "bundle");
    await mkdir(path.join(bundle, "guides"), { recursive: true });
    await writeFile(path.join(bundle, "index.md"), "old");
    await writeFile(path.join(bundle, "guides", "index.md"), "nested");
    await assert.rejects(materialize({ from: path.join(bundle, "guides"), bundleDir: bundle }), /is inside/);
    assert.equal(await readFile(path.join(bundle, "index.md"), "utf8"), "old");

    const cased = await folder({ "index.md": "i", "Assistant/instructions.md": "x" });
    await assert.rejects(materialize({ from: cased, bundleDir: bundle }), /is configuration/);
    await rm(cased, { recursive: true, force: true });
  } finally {
    for (const dir of [exported, victim, parent]) await rm(dir, { recursive: true, force: true });
  }
});

test("materialize refuses a linked source export and leaves it untouched", async () => {
  const exported = await folder({ "index.md": "i" });
  const parent = await folder({});
  const bundle = await folder({ "index.md": "old", "assistant/instructions.md": "config" });
  try {
    const linked = path.join(parent, "export");
    await symlink(exported, linked);
    await assert.rejects(materialize({ from: linked, bundleDir: bundle }), /not a folder/);
    assert.deepEqual(await listFiles(exported), ["index.md"], "the source gains no assistant/");
    assert.equal(await readFile(path.join(bundle, "index.md"), "utf8"), "old");
  } finally {
    for (const dir of [exported, parent, bundle]) await rm(dir, { recursive: true, force: true });
  }
});


const TOKEN = `sbw_${"t".repeat(43)}`;
const WORKLOAD = { SUPERBEE_ACCESS_TOKEN: TOKEN, SUPERBEE_HOST: HOSTED_CONTENT.gateway };
const SITE = { "index.md": "# Docs\n", "guides/a.md": "---\ntype: Guide\n---\n# A\n", "guides/index.md": "# Guides\n", "visuals/x.svg": "<svg/>" };

/** The export folder and receipt.json the library path writes for `archive`, or its refusal. */
async function libraryExport(archive, { env = WORKLOAD, answer, pages } = {}) {
  const parent = await folder({});
  const host = exportHost(archive, { answer, pages });
  const request = mock.method(globalThis, "fetch", host.fetch);
  const to = path.join(parent, "export");
  try {
    const receipt = await exportReceipt(await exportHosted({ to, env, run: () => assert.fail("no CLI with a bearer") }), to);
    return { parent, to, receipt, requests: host.requests };
  } catch (error) {
    return { parent, to, error, requests: host.requests };
  } finally {
    request.mock.restore();
  }
}

test("with a bearer, export downloads through the library from the gateway constant only", async () => {
  assert.equal(exportPath(WORKLOAD), "library");
  const { parent, to, receipt, requests, error } = await libraryExport(exportArchive(SITE));
  try {
    assert.equal(error, undefined);
    assert.ok(requests.length >= 1);
    for (const request of requests) {
      assert.equal(new URL(request.url).origin, HOSTED_CONTENT.gateway);
      assert.equal(new URL(request.url).pathname, "/sync/v1/export");
      assert.equal(request.authorization, `Bearer ${TOKEN}`);
      assert.equal(request.redirect, "error", "a redirect could carry the bearer elsewhere");
      assert.equal(request.body.bundleId, HOSTED_CONTENT.bundle, "the bundle is qualified by its workspace");
    }
    assert.deepEqual(await listFiles(to), ["guides/a.md", "guides/index.md", "index.md", "visuals/x.svg"]);
    assert.equal(await readFile(path.join(to, "guides/a.md"), "utf8"), SITE["guides/a.md"]);
    assert.deepEqual(receipt, {
      schema: RECEIPT_SCHEMA, bundle: HOSTED_CONTENT.bundle, host: HOSTED_CONTENT.gateway, revision: 7,
      exportedAt: "2026-10-17T12:00:00.000Z", documents: 1, reserved: 2, blobs: 1,
      bytes: Object.values(SITE).reduce((sum, text) => sum + Buffer.byteLength(text), 0), files: 4,
      treeDigest: await treeDigest(to, await listFiles(to)),
    });
    assert.deepEqual((await readdir(parent)).sort(), ["export"], "no staging folder is left beside the export");
    // The snapshot consumer accepts exactly this receipt and tree.
    await writeFile(path.join(parent, "receipt.json"), JSON.stringify(receipt));
    const bundle = await folder({ "index.md": "old" });
    try {
      const placed = await materializeSnapshot({ directory: parent, bundleDir: bundle });
      assert.equal(placed.treeDigest, receipt.treeDigest);
    } finally { await rm(bundle, { recursive: true, force: true }); }
  } finally { await rm(parent, { recursive: true, force: true }); }
});

test("a paged export is joined page by page into the same tree and receipt as the whole archive", async () => {
  const whole = await libraryExport(exportArchive(SITE));
  const paged = await libraryExport(exportArchive(SITE), { pages: exportPages(SITE, 2) });
  try {
    assert.equal(whole.error, undefined);
    assert.equal(paged.error, undefined);
    assert.deepEqual(paged.requests.map((request) => [request.body.paged, request.body.cursor]), [[true, undefined], [true, "p1"]]);
    for (const request of paged.requests) assert.equal(request.redirect, "error");
    assert.deepEqual(paged.receipt, whole.receipt);
    assert.deepEqual(await compareTrees(paged.to, whole.to), { identical: 4, differ: [], onlyLeft: [], onlyRight: [] });
    // A page that leaves a gap is refused, and nothing is written.
    const pages = exportPages(SITE, 1);
    const gap = await libraryExport(exportArchive(SITE), { pages: [pages[0], pages[2], pages[2], pages[3]] });
    try {
      assert.match(gap.error?.message ?? "", /verification: manifest_mismatch/);
      assert.deepEqual(await readdir(gap.parent), []);
    } finally { await rm(gap.parent, { recursive: true, force: true }); }
  } finally { for (const dir of [whole.parent, paged.parent]) await rm(dir, { recursive: true, force: true }); }
});

test("the library and the pinned CLI write the same tree, tree digest and receipt for the same hosted export", async () => {
  const archive = exportArchive(SITE);
  const library = await libraryExport(archive);
  const root = await folder({});
  const preload = path.join(root, "transport.mjs");
  try {
    assert.equal(library.error, undefined);
    // The pinned CLI as CI ran it before (a workload bearer), against the same synthetic host.
    await writeFile(preload, `
      import os from "node:os";
      import { syncBuiltinESMExports } from "node:module";
      import { exportArchive, exportHost } from ${JSON.stringify(pathToFileURL(path.resolve("test/hosted-export-fixture.mjs")).href)};
      os.homedir = () => ${JSON.stringify(path.join(root, "home"))};
      syncBuiltinESMExports();
      globalThis.fetch = exportHost(exportArchive(${JSON.stringify(SITE)})).fetch;
    `);
    const to = path.join(root, "export");
    const cli = exportThroughCli({
      to, env: { ...process.env, ...WORKLOAD },
      run: (command, args, options) => spawnSync(command, ["--import", pathToFileURL(preload).href, ...args], options),
    });
    const fromCli = await exportReceipt(checkReceipt(cli), to);
    assert.deepEqual(library.receipt, fromCli);
    assert.deepEqual(await compareTrees(library.to, to), { identical: 4, differ: [], onlyLeft: [], onlyRight: [] });
  } finally { for (const dir of [library.parent, root]) await rm(dir, { recursive: true, force: true }); }
});

test("a SUPERBEE_HOST other than the gateway constant is refused before the bearer is sent", async () => {
  for (const host of ["https://elsewhere.example", "https://mcp.getsuperbee.com.evil.example", "http://mcp.getsuperbee.com", undefined]) {
    const { parent, error, requests } = await libraryExport(exportArchive(SITE), { env: { SUPERBEE_ACCESS_TOKEN: TOKEN, SUPERBEE_HOST: host } });
    try {
      assert.match(error?.message ?? "", /not https:\/\/mcp\.getsuperbee\.com; the workload bearer is sent only to/);
      assert.deepEqual(requests, [], `no request for ${host}`);
      assert.deepEqual(await readdir(parent), []);
    } finally { await rm(parent, { recursive: true, force: true }); }
  }
});

test("the library path refuses each receipt invariant and the configuration and dot entries", async (t) => {
  const cases = [
    [exportArchive(SITE, { bundleId: "other" }), /verification: wrong_bundle/],
    [exportArchive({ "index.md": "# Docs\n", "visuals/x.svg": "<svg/>" }), /no documents/],
    [exportArchive({ "guides/a.md": "# A\n", "guides/index.md": "# G\n" }), /no root index/],
    [exportArchive({ "guides/a.md": "# A\n" }), /no root index/],
    [exportArchive({ ...SITE, "assistant/instructions.md": "# x\n" }), /assistant\/ is configuration/],
    [exportArchive({ ...SITE, ".superbee/checkout.json": "{}" }), /verification: unsafe_path/],
    [exportArchive({ ...SITE, "guides/.hidden.md": "# h\n" }), /verification: unsafe_path/],
    [exportArchive(SITE, { tamper: "guides/a.md" }), /verification: manifest_mismatch/],
  ];
  for (const [archive, message] of cases) {
    const { parent, to, error } = await libraryExport(archive);
    try {
      assert.match(error?.message ?? "", message);
      assert.equal(await lstat(to).catch(() => null), null, `${message}: --to is never created`);
      assert.deepEqual(await readdir(parent), [], "nothing is written for a refused export");
    } finally { await rm(parent, { recursive: true, force: true }); }
  }
  // The pre-check is the folder check's own rule (configuration case-folded, as checkExport folds it).
  const cased = await libraryExport(exportArchive({ ...SITE, "Assistant/x.md": "# x\n" }));
  try {
    assert.match(cased.error?.message ?? "", /Assistant\/ is configuration/);
    assert.deepEqual(await readdir(cased.parent), []);
  } finally { await rm(cased.parent, { recursive: true, force: true }); }
  assert.throws(() => checkExportPaths(["index.md", "assistant/a.md"]), /is configuration/);
  assert.throws(() => checkExportPaths(["index.md", "a/.b"]), /dot entry/);
  checkExportPaths(["index.md", "guides/a.md"]);
  // A dot entry that reached the folder is refused by the folder check as well.
  const dotted = await folder({ "index.md": "i", "guides/.x.md": "x" });
  try { await assert.rejects(checkExport(dotted), /dot entry/); } finally { await rm(dotted, { recursive: true, force: true }); }
  // A non-empty folder or one inside the bundle is refused before any request.
  const full = await folder({ "keep.md": "k" });
  try {
    const host = exportHost(exportArchive(SITE));
    t.mock.method(globalThis, "fetch", host.fetch);
    await assert.rejects(exportHosted({ to: full, env: WORKLOAD }), /exists; export needs a new folder/);
    await assert.rejects(exportHosted({ to: path.join(BUNDLE_PATH, "x"), env: WORKLOAD }), /is inside/);
    await assert.rejects(exportHosted({ to: path.join(BUNDLE_PATH, "..notes"), env: WORKLOAD }), /is inside/);
    assert.deepEqual(host.requests, []);
  } finally { await rm(full, { recursive: true, force: true }); }
});

test("a file written while the workload downloads the export survives placement", async (t) => {
  const parent = await folder({});
  const to = path.join(parent, "export");
  const file = path.join(to, "concurrent.md");
  try {
    await mkdir(to);
    const host = exportHost(exportArchive(SITE));
    t.mock.method(globalThis, "fetch", async (...args) => {
      await writeFile(file, "keep");
      return host.fetch(...args);
    });
    await assert.rejects(exportHosted({ to, env: WORKLOAD }), /no longer empty/);
    assert.equal(await readFile(file, "utf8"), "keep");
    assert.deepEqual(await listFiles(parent), ["export/concurrent.md"]);
    assert.deepEqual(await readdir(parent), ["export"]);
  } finally { await rm(parent, { recursive: true, force: true }); }
});

test("the library's typed failures become the existing user-facing failures, never with the bearer", async () => {
  const refused = (code, status) => () => Response.json({ error: { code, message: `refused ${TOKEN}`, retryable: false } }, { status });
  const timeout = () => { throw Object.assign(new Error(`timed out ${TOKEN}`), { name: "AbortError" }); };
  const cases = [
    [refused("unauthenticated", 401), /\(auth\): the host refused the workload bearer \(401 unauthenticated\)/],
    [refused("PERMISSION_DENIED", 403), /\(auth\): the workload bearer may not export/],
    [refused("bundle_not_found", 404), /\(not found\): no hosted bundle holaxis-sites\/superbee-docs/],
    [() => Response.json({ error: "not_found" }, { status: 404 }), /\(route not served\): the host does not serve \/sync\/v1\/export/],
    [timeout, /\(deadline\): no answer within 60 s/],
    [() => { throw new TypeError(`fetch failed ${TOKEN}`); }, /\(unavailable\)/],
    [refused("RUNTIME", 500), /\(refused\): the host answered 500 RUNTIME/],
  ];
  for (const [answer, message] of cases) {
    const { parent, error } = await libraryExport(exportArchive(SITE), { answer });
    try {
      assert.match(error?.message ?? "", message);
      assert.match(error.message, /^hosted export of holaxis-sites\/superbee-docs from https:\/\/mcp\.getsuperbee\.com failed/);
      assert.equal(error.message.includes(TOKEN), false);
      assert.equal(error.cause, undefined, "no transport error rides along to a log");
      assert.equal(error.exit, 1);
      assert.deepEqual(await readdir(parent), []);
    } finally { await rm(parent, { recursive: true, force: true }); }
  }
  // Every typed failure maps, and a message that names the bearer is redacted.
  assert.match(libraryFailure(new HostedExportError("stopped", "superbee-docs", "x")), /\(deadline\): the export stopped part way/);
  assert.match(libraryFailure(new HostedExportError("too_large", "superbee-docs", "x", { maximum: 5 })), /\(verification\): the export is larger than 5 bytes/);
  assert.match(libraryFailure(new HostedExportError("source_changed", "superbee-docs", "x")), /\(source changed\)/);
  assert.match(libraryFailure(new ExportArchiveError("incomplete", "cut")), /\(verification: incomplete\): cut/);
  assert.match(libraryFailure(new HostedCarrierError("denied")), /\(auth\): no credential/);
  const { parent, error } = await libraryExport(exportArchive(SITE), { answer: () => { throw Object.assign(new Error("x"), { name: "Oops" }); } });
  try { assert.equal(error.message.includes(TOKEN), false); } finally { await rm(parent, { recursive: true, force: true }); }
  // A placement failure on a host-chosen path that carries the bearer's text is redacted too.
  const long = `${TOKEN}/${"a".repeat(297)}.md`;
  const placed = await libraryExport(exportArchive({ ...SITE, [long]: "# l\n" }));
  try {
    assert.ok(placed.error, "a 300-character segment cannot be placed");
    assert.match(placed.error.message, /^hosted export of holaxis-sites\/superbee-docs from https:\/\/mcp\.getsuperbee\.com failed/);
    assert.match(placed.error.message, /\(placement: ENAMETOOLONG\)/);
    assert.equal(placed.error.message.includes(TOKEN), false);
    assert.equal(placed.error.cause, undefined);
    assert.equal(placed.error.exit, 1);
    assert.deepEqual(await readdir(placed.parent), [], "nothing is written");
  } finally { await rm(placed.parent, { recursive: true, force: true }); }
  // A refusal from materializeExport itself (an OKF edition it does not place) is wrapped, not raw.
  assert.match(libraryFailure(new ExportArchiveError("unsupported_format", "the exported OKF edition is not supported")), /\(verification: unsupported_format\)/);
  assert.match(libraryFailure(Object.assign(new Error(`ENAMETOOLONG: open '/t/${TOKEN}'`), { code: "ENAMETOOLONG", syscall: "open" })), /\(placement: ENAMETOOLONG\)/);
  // A verifier message naming a path that carries the bearer's text is redacted.
  const leaky = `guides/${TOKEN}.md`;
  const tampered = await libraryExport(exportArchive({ ...SITE, [leaky]: "# t\n" }, { tamper: leaky }));
  try {
    assert.match(tampered.error.message, /verification: manifest_mismatch\): guides\/\[redacted\]\.md does not match/);
    assert.equal(tampered.error.message.includes(TOKEN), false);
  } finally { await rm(tampered.parent, { recursive: true, force: true }); }
});

const trustedRun = {
  id: 42, status: "completed", conclusion: "success", head_branch: "main", event: "workflow_dispatch",
  path: ".github/workflows/verify-production.yml", head_sha: "a".repeat(40),
  repository: { id: 1349797123 }, head_repository: { id: 1349797123 }, run_attempt: 1,
};
const retainedArtifact = { id: 123, name: "superbee-docs-hosted-content-42", expired: false, expires_at: "2099-01-01T00:00:00Z" };

test("CI snapshot selects only a retained export from a successful trusted main production run", async () => {
  const select = (run = trustedRun, artifact = retainedArtifact, ancestor = true) => selectSnapshot({
    api: async (endpoint) => endpoint.includes("/artifacts?") ? { artifacts: [artifact] } : { workflow_runs: [run] },
    isMainAncestor: async () => ancestor,
  });
  assert.deepEqual(await select(), { mode: "published", runId: 42, sourceCommit: "a".repeat(40), artifactId: 123, name: retainedArtifact.name });
  for (const change of [{ event: "pull_request" }, { conclusion: "failure" }, { status: "in_progress" },
    { head_branch: "feature" }, { path: ".github/workflows/other.yml" }, { head_repository: { id: 99 } },
    { repository: { id: 99 } }]) await assert.rejects(select({ ...trustedRun, ...change }), /no retained verified main/);
  for (const change of [{ expired: true }, { expires_at: "2000-01-01T00:00:00Z" }, { name: "other" }, { name: "superbee-docs-prepared-content-42" }]) {
    await assert.rejects(select(trustedRun, { ...retainedArtifact, ...change }), /no retained verified main/);
  }
  await assert.rejects(select(trustedRun, retainedArtifact, false), /no retained verified main/);
});

test("published readers find the deployed export behind a page of successful preparations", async () => {
  const preparations = Array.from({ length: 30 }, (_, index) => ({ ...trustedRun, id: 72 - index }));
  const result = await selectSnapshot({
    isMainAncestor: async () => true,
    api: async (endpoint) => {
      const url = new URL(endpoint, "https://api.github.com/");
      if (url.pathname.endsWith("/runs")) {
        return { total_count: 31, workflow_runs: url.searchParams.get("page") === "2" ? [trustedRun] : preparations };
      }
      const run = url.pathname.split("/").at(-2);
      return { artifacts: [run === "42" ? retainedArtifact : { ...retainedArtifact, name: `superbee-docs-prepared-content-${run}` }] };
    },
  });
  assert.equal(result.runId, trustedRun.id);
});

const acquireJob = {
  name: "acquire", status: "completed", conclusion: "success", run_attempt: 1,
  started_at: "2026-10-21T18:03:28Z", completed_at: "2026-10-21T18:04:01Z",
};
const acquiredArtifact = { ...retainedArtifact, created_at: "2026-10-21T18:03:58Z" };
// The October 21 shape: acquire verified the export, then the build failed on a Git change in review.
const buildFailedRun = { ...trustedRun, conclusion: "failure", run_attempt: 1 };

test("CI snapshot in acquired mode selects the acquire job's export even when a later job failed", async () => {
  const select = ({ runs = [buildFailedRun], jobs = [acquireJob], artifact = acquiredArtifact, ancestor = true, endpoints = [] } = {}) => selectSnapshot({
    mode: "acquired",
    api: async (endpoint) => {
      endpoints.push(endpoint);
      if (endpoint.includes("/jobs?")) return { jobs: typeof jobs === "function" ? jobs(endpoint) : jobs };
      if (endpoint.includes("/artifacts?")) return { artifacts: [typeof artifact === "function" ? artifact(endpoint) : artifact] };
      return { workflow_runs: runs };
    },
    isMainAncestor: async () => ancestor,
  });
  const endpoints = [];
  assert.deepEqual(await select({ endpoints }), { mode: "acquired", runId: 42, sourceCommit: "a".repeat(40), artifactId: 123, name: retainedArtifact.name });
  assert.equal(endpoints[0].includes("status=success"), false, "acquired mode must list failed runs");
  assert.ok(endpoints.some((endpoint) => endpoint.includes("/runs/42/jobs?filter=latest")), "acquired mode reads the latest attempt's jobs");
  const prepared = { ...acquiredArtifact, name: "superbee-docs-prepared-content-42" };
  assert.equal((await select({ runs: [trustedRun], artifact: prepared })).name, prepared.name);
  await assert.rejects(select({ artifact: prepared }), /no retained/);
  await assert.rejects(select({ runs: [{ ...trustedRun, event: "schedule" }], artifact: prepared }), /no retained/);
  assert.deepEqual((await select({ runs: [trustedRun] })).runId, 42, "a fully successful run qualifies too");

  const refused = /no retained acquire-verified main/;
  for (const change of [{ event: "pull_request" }, { status: "in_progress" }, { head_branch: "feature" },
    { path: ".github/workflows/other.yml" }, { head_repository: { id: 99 } }, { repository: { id: 99 } }]) {
    await assert.rejects(select({ runs: [{ ...buildFailedRun, ...change }] }), refused, JSON.stringify(change));
  }
  assert.equal((await select({ jobs: [acquireJob, { ...acquireJob, name: "build", conclusion: "failure" }] })).runId, 42,
    "other jobs in the run do not count as acquire");
  for (const jobs of [[], [{ ...acquireJob, name: "build" }], [{ ...acquireJob, conclusion: "failure" }], [{ ...acquireJob, status: "in_progress" }],
    [acquireJob, acquireJob], [{ ...acquireJob, run_attempt: 2 }], [{ ...acquireJob, completed_at: null }]]) {
    await assert.rejects(select({ runs: [{ ...buildFailedRun, run_attempt: 1 }], jobs }), refused, JSON.stringify(jobs));
  }
  for (const created_at of ["2026-10-21T18:03:27Z", "2026-10-21T18:04:02Z", undefined]) {
    await assert.rejects(select({ artifact: { ...acquiredArtifact, created_at } }), refused, `artifact created ${created_at}`);
  }
  await assert.rejects(select({ artifact: { ...acquiredArtifact, expired: true } }), refused);
  await assert.rejects(select({ ancestor: false }), refused);

  // A newer run whose acquire failed falls through to the older run whose acquire succeeded.
  const older = { ...buildFailedRun, id: 41 };
  const picked = await select({
    runs: [buildFailedRun, older],
    jobs: (endpoint) => [endpoint.includes("/runs/42/") ? { ...acquireJob, conclusion: "failure" } : acquireJob],
    artifact: (endpoint) => ({ ...acquiredArtifact, name: `superbee-docs-hosted-content-${endpoint.includes("/runs/41/") ? 41 : 42}` }),
  });
  assert.equal(picked.runId, 41);
});

test("CI snapshot refuses an unknown mode and published mode still refuses a failed run", async () => {
  await assert.rejects(selectSnapshot({ mode: "latest", api: async () => ({}), isMainAncestor: async () => true }), /snapshot mode must be one of/);
  await assert.rejects(selectSnapshot({
    api: async (endpoint) => endpoint.includes("/artifacts?") ? { artifacts: [acquiredArtifact] } : { workflow_runs: [buildFailedRun] },
    isMainAncestor: async () => true,
  }), /no retained verified main/);
});

test("check.yml reads the acquire-verified export on every event; the published-site workflows keep the default", async () => {
  const read = (name) => readFile(`.github/workflows/${name}`, "utf8");
  assert.match(await read("check.yml"), /hosted-content\.mjs snapshot --mode acquired\n/);
  assert.match(await read("assistant-eval.yml"),
    /hosted-content\.mjs snapshot --mode \$\{\{ github\.event_name == 'pull_request' && 'acquired' \|\| 'published' \}\}\n/);
  for (const name of ["release-documentation-freshness.yml", "architecture-freshness.yml"]) {
    assert.match(await read(name), /hosted-content\.mjs snapshot\n/, name);
  }
});

test("snapshot receipt and complete content bytes are checked before replacing the reader tree", async () => {
  const root = await folder({ "export/index.md": "i", "export/guides/a.md": "page" });
  const bundle = await folder({ "index.md": "keep" });
  const receipt = {
    schema: RECEIPT_SCHEMA, bundle: HOSTED_CONTENT.bundle, host: HOSTED_CONTENT.gateway,
    revision: 3, exportedAt: "2026-10-16T00:00:00.000Z", documents: 1, reserved: 1, blobs: 0,
    bytes: 5, files: 2, treeDigest: await treeDigest(path.join(root, "export"), ["guides/a.md", "index.md"]),
  };
  try {
    for (const change of [{ host: "https://elsewhere" }, { bundle: "other" }, { files: 3 }, { bytes: 6 }, { treeDigest: V(0) }]) {
      await writeFile(path.join(root, "receipt.json"), JSON.stringify({ ...receipt, ...change }));
      await assert.rejects(materializeSnapshot({ directory: root, bundleDir: bundle }));
      assert.equal(await readFile(path.join(bundle, "index.md"), "utf8"), "keep");
    }
    await writeFile(path.join(root, "receipt.json"), JSON.stringify(receipt));
    const { createHash } = await import("node:crypto");
    const expectedReceiptSha256 = createHash("sha256").update(JSON.stringify(receipt)).digest("hex");
    await writeFile(path.join(root, "receipt.json"), JSON.stringify({ ...receipt, revision: 4 }));
    await assert.rejects(materializeSnapshot({ directory: root, bundleDir: bundle, expectedReceiptSha256 }), /differs from the verified export/);
    assert.equal(await readFile(path.join(bundle, "index.md"), "utf8"), "keep");
    await writeFile(path.join(root, "receipt.json"), JSON.stringify(receipt));
    const placed = await materializeSnapshot({ directory: root, bundleDir: bundle, expectedReceiptSha256 });
    assert.equal(placed.revision, 3);
    assert.deepEqual(await listFiles(bundle), ["guides/a.md", "index.md"]);
  } finally { for (const dir of [root, bundle]) await rm(dir, { recursive: true, force: true }); }
});

test("nested acquire exports outrank older published runs without confusing the two snapshot modes", async () => {
  const older = { ...trustedRun, id: 41, head_sha: "b".repeat(40) };
  const nested = { ...acquireJob, name: "acquire / hosted workload" };
  const api = async (endpoint) => {
    if (endpoint.includes("/jobs?")) return { jobs: [endpoint.includes("/runs/41/") ? acquireJob : nested] };
    if (endpoint.includes("/artifacts?")) return { artifacts: [{ ...acquiredArtifact, name: `superbee-docs-hosted-content-${endpoint.includes("/runs/41/") ? 41 : 42}` }] };
    return { workflow_runs: endpoint.includes("status=success") ? [older] : [buildFailedRun, older] };
  };
  const options = { api, isMainAncestor: async () => true };
  assert.equal((await selectSnapshot({ ...options, mode: "acquired" })).runId, 42);
  assert.equal((await selectSnapshot({ ...options, mode: "published" })).runId, 41);
  for (const jobs of [
    [{ ...nested, name: "ask-source / hosted workload" }],
    [{ ...nested, name: "acquire / hosted workload extra" }],
    [{ ...nested, name: "foreign / acquire / hosted workload" }],
    [nested, acquireJob], [nested, nested],
    [{ ...nested, run_attempt: 2 }], [{ ...nested, run_attempt: undefined }],
    [{ ...nested, conclusion: "failure" }],
  ]) {
    await assert.rejects(selectSnapshot({ mode: "acquired", isMainAncestor: async () => true, api: async (endpoint) => {
      if (endpoint.includes("/jobs?")) return { jobs };
      if (endpoint.includes("/artifacts?")) return { artifacts: [acquiredArtifact] };
      return { workflow_runs: [buildFailedRun] };
    } }), /no retained acquire-verified main/u, JSON.stringify(jobs));
  }
  for (const run_attempt of [undefined, 0, "1"]) await assert.rejects(selectSnapshot({ mode: "acquired", isMainAncestor: async () => true, api: async (endpoint) => {
    if (endpoint.includes("/jobs?")) return { jobs: [nested] };
    if (endpoint.includes("/artifacts?")) return { artifacts: [acquiredArtifact] };
    return { workflow_runs: [{ ...buildFailedRun, run_attempt }] };
  } }), /no retained acquire-verified main/u);
});
