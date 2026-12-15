import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { WRITER_BIN_ENV, assertHostedWriter, main, pinnedBin } from "../scripts/content-writer.mjs";

async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "docs-content-writer-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = path.join(root, "superbee.mjs");
  const state = path.join(root, "receipt.json");
  const trace = path.join(root, "trace.jsonl");
  const directory = path.join(root, ".superbee");
  await writeFile(bin, `#!${process.execPath}
import {appendFileSync,readFileSync,mkdirSync} from 'node:fs';
const args=process.argv.slice(2);
appendFileSync(${JSON.stringify(trace)}, JSON.stringify(args)+'\\n');
if(args[0]==='checkout') mkdirSync(${JSON.stringify(directory)});
if(args[0]==='bundle') process.stdout.write(readFileSync(${JSON.stringify(state)}));
`);
  await chmod(bin, 0o755);
  const receipt = { home: "hosted", available: true, locator: { kind: "local-path", path: directory },
    hosted: { host: "https://mcp.getsuperbee.com", bundle_id: "superbee-docs", workspace: "org:13f08d25-21bb-406a-bf0c-9782ba34c5b8", principal: "principal-id" } };
  const set = (value) => writeFile(state, JSON.stringify(value));
  await set(receipt);
  return { root, bin, directory, receipt, set, trace: async () => (await readFile(trace, "utf8")).trim().split("\n").map(JSON.parse) };
}

test("guard uses public locate and rejects nonhosted, wrong target and invalid workspace receipts", async (t) => {
  const f = await fixture(t);
  await mkdir(f.directory);
  assert.deepEqual(await assertHostedWriter(f), f.receipt);
  for (const changed of [
    { ...f.receipt, home: "local" },
    { ...f.receipt, hosted: { ...f.receipt.hosted, host: "https://other.example" } },
    { ...f.receipt, hosted: { ...f.receipt.hosted, bundle_id: "other" } },
    { ...f.receipt, hosted: { ...f.receipt.hosted, workspace: null } },
    { ...f.receipt, hosted: { ...f.receipt.hosted, workspace: "another-workspace" } },
    { ...f.receipt, locator: { kind: "local-path", path: f.root } },
  ]) {
    await f.set(changed);
    await assert.rejects(assertHostedWriter(f), /registered hosted checkout/);
  }
  assert.deepEqual((await f.trace())[0], ["bundle", "locate", "--dir", f.directory, "--json"]);
});

test("checkout only creates an absent folder, sync is explicit and wrapper preserves arguments and exit status", async (t) => {
  const f = await fixture(t);
  assert.equal(await main(["checkout"], f), 0);
  assert.deepEqual((await f.trace())[0], ["checkout", "holaxis-sites/superbee-docs", "--host", "https://mcp.getsuperbee.com", "--dir", f.directory]);
  assert.equal(await main(["checkout"], f), 0);
  assert.equal((await f.trace()).filter((args) => args[0] === "checkout").length, 1);
  const output = path.join(f.root, "child.json");
  const code = `require('node:fs').writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)));process.exitCode=7`;
  assert.equal(await main(["--", process.execPath, "-e", code, output, "literal $(no-shell)", "with spaces"], f), 7);
  assert.deepEqual(JSON.parse(await readFile(output, "utf8")), ["literal $(no-shell)", "with spaces"]);
  assert.equal((await f.trace()).some((args) => args[0] === "sync"), false);
  assert.equal(await main(["sync"], f), 0);
  assert.deepEqual((await f.trace()).at(-1), ["sync", "--dir", f.directory]);
  await f.set({ ...f.receipt, home: "local" });
  await assert.rejects(main(["checkout"], f), /registered hosted checkout/);
  await assert.rejects(main(["--", process.execPath, "-e", "throw Error('must not run')"], f), /registered hosted checkout/);
  assert.equal((await f.trace()).filter((args) => args[0] === "checkout").length, 1);
});

test("guard refuses symlinked bundle roots before invoking the CLI", async (t) => {
  const f = await fixture(t);
  await symlink(f.root, f.directory);
  await assert.rejects(assertHostedWriter(f), /registered hosted checkout/);
  await assert.rejects(readFile(path.join(f.root, "trace.jsonl")), { code: "ENOENT" });
});

test("wrapped writers see the writer CLI as superbee on PATH and by name", async (t) => {
  const f = await fixture(t);
  await mkdir(f.directory);
  const output = path.join(f.root, "child.json");
  const code = `const {execFileSync}=require('node:child_process');require('node:fs').writeFileSync(process.argv[1], JSON.stringify({named: process.env.${WRITER_BIN_ENV}, onPath: execFileSync('superbee', ['bundle', 'locate', '--json']).toString()}))`;
  assert.equal(await main(["--", process.execPath, "-e", code, output], f), 0);
  const seen = JSON.parse(await readFile(output, "utf8"));
  assert.equal(seen.named, f.bin);
  assert.deepEqual(JSON.parse(seen.onPath), f.receipt);
  assert.deepEqual((await f.trace()).at(-1), ["bundle", "locate", "--json"]);
});

test("a missing writer CLI is reported as such, not as an unregistered checkout", async (t) => {
  const f = await fixture(t);
  await mkdir(f.directory);
  const missing = { root: f.root, bin: path.join(f.root, "absent", "superbee.mjs") };
  await assert.rejects(assertHostedWriter(missing), /writer CLI is not installed/);
  await assert.rejects(main(["sync"], missing), /writer CLI is not installed/);
});

test("the pinned writer acknowledges hosted link reports on replace and after a lost reply", async (t) => {
  const host = "https://writer.example";
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = [encode({ alg: "none", typ: "JWT" }), encode({ aud: `${host}/mcp`, sub: "test" }), "sig"].join(".");
  for (const drop of ["", "yes"]) {
    const root = await mkdtemp(path.join(os.tmpdir(), "docs-writer-sync-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const run = (...args) => JSON.parse(execFileSync(process.execPath, [
      "--import", new URL("./hosted-writer-fixture.mjs", import.meta.url).href, pinnedBin(process.cwd()),
      ...args, "--dir", ".superbee", "--json",
    ], { cwd: root, env: { HOME: root, PATH: process.env.PATH, SUPERBEE_ACCESS_TOKEN: token, DROP_REPLY: drop } }));
    run("checkout", "notes", "--host", host);
    run("doc", "update", "notes/one", "--body", "one edited", "--actor", "process:release-docs-automation");
    const receipt = run("sync");
    assert.equal(receipt.status, "synced");
    assert.equal(receipt.counts.committed, 1);
    assert.equal(run("sync").status, "up_to_date");
  }
});
