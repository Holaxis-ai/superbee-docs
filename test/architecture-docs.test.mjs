import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import { architectureImpact, checkArchitecture } from "../scripts/architecture-docs.mjs";

const run = promisify(execFile);

async function git(root, ...args) {
  return (await run("git", ["-C", root, ...args], { encoding: "utf8" })).stdout.trim();
}

async function commit(root, message) {
  await git(root, "add", "-A");
  await git(root, "commit", "-m", message);
  return git(root, "rev-parse", "HEAD");
}

function sourceDocument(pin) {
  return `---
type: Source
title: Source
---
# Evidence

- \`source_repository\`: \`https://github.com/Holaxis-ai/superbee\`
- \`source_commit\`: \`${pin}\`
`;
}

function architecturePage(pin, { anchor = "L1-L2", citationSha = pin } = {}) {
  return `---
type: Diagram
title: Mutation
---
# Evidence

[backend](https://github.com/Holaxis-ai/superbee/blob/${citationSha}/packages/core/src/backend.ts#${anchor})

[pinned implementation evidence](../sources/superbee-codebase-main.md)
`;
}

function triggerDocument(triggers = ["packages/core/src/backend.ts"]) {
  return `---
type: Documentation Trigger
title: Mutation trigger
---
# Affected pages

[Mutation](../../architecture/mutation.md)

# Source paths

${triggers.map((trigger) => `- \`${trigger}\``).join("\n")}

# Product events

None.

# Review action

Review the page.

# Evidence

[source](../../sources/superbee-codebase-main.md)
`;
}

async function writeTrigger(docs, triggers) {
  await writeFile(join(docs, ".superbee/maintenance/documentation-triggers/mutation.md"), triggerDocument(triggers));
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "architecture-docs-test-"));
  const source = join(root, "source");
  const docs = join(root, "docs");
  await mkdir(join(source, "packages/core/src"), { recursive: true });
  await mkdir(join(source, "packages/board-git/src"), { recursive: true });
  await mkdir(join(docs, ".superbee/sources"), { recursive: true });
  await mkdir(join(docs, ".superbee/architecture"), { recursive: true });
  await mkdir(join(docs, ".superbee/maintenance/documentation-triggers"), { recursive: true });
  await run("git", ["init", source]);
  await git(source, "config", "user.name", "Architecture test");
  await git(source, "config", "user.email", "architecture@example.test");
  await git(source, "remote", "add", "origin", "https://github.com/Holaxis-ai/superbee.git");
  await writeFile(join(source, "packages/core/src/backend.ts"), "export const one = 1;\nexport const two = 2;\n");
  await writeFile(join(source, "packages/core/src/document-write-policy.ts"), "export const policy = 1;\n");
  await writeFile(join(source, "packages/board-git/src/porcelain.ts"), "export const push = 1;\n");
  await writeFile(join(source, "README.md"), "initial\n");
  const pin = await commit(source, "initial source");
  await writeFile(join(docs, ".superbee/sources/superbee-codebase-main.md"), sourceDocument(pin));
  await writeFile(join(docs, ".superbee/architecture/mutation.md"), architecturePage(pin));
  await writeTrigger(docs, ["packages/core/src/backend.ts"]);
  return { root, source, docs, pin };
}

test("architecture check validates one source authority, citations, triggers, and anchors", async () => {
  const value = await fixture();
  try {
    const before = await Promise.all([
      readFile(join(value.docs, ".superbee/sources/superbee-codebase-main.md")),
      readFile(join(value.docs, ".superbee/architecture/mutation.md")),
    ]);
    const result = await checkArchitecture({ root: value.docs, source: value.source });
    assert.equal(result.sourceCommit, value.pin);
    assert.deepEqual(result.pages.map((page) => page.id), ["architecture/mutation"]);
    const after = await Promise.all([
      readFile(join(value.docs, ".superbee/sources/superbee-codebase-main.md")),
      readFile(join(value.docs, ".superbee/architecture/mutation.md")),
    ]);
    assert.deepEqual(after, before);
  } finally {
    await rm(value.root, { recursive: true, force: true });
  }
});

test("forward impact distinguishes no impact from semantic review and supports one historical commit", async () => {
  const value = await fixture();
  try {
    await writeFile(join(value.source, "README.md"), "unrelated\n");
    const readmeHead = await commit(value.source, "readme only");
    const noImpact = await architectureImpact({ root: value.docs, source: value.source, head: readmeHead });
    assert.equal(noImpact.status, "no_impact");
    assert.deepEqual(noImpact.pages, []);

    await writeFile(join(value.source, "packages/core/src/backend.ts"), "export const one = 2;\nexport const two = 2;\n");
    const relevantHead = await commit(value.source, "change backend");
    const impacted = await architectureImpact({ root: value.docs, source: value.source, head: relevantHead });
    assert.equal(impacted.status, "semantic_review_required");
    assert.deepEqual(impacted.pages.map((page) => page.id), ["architecture/mutation"]);
    assert.deepEqual(impacted.pages[0].matches, [{ status: "M", path: "packages/core/src/backend.ts" }]);

    const historical = await architectureImpact({ root: value.docs, source: value.source, change: relevantHead });
    assert.equal(historical.mode, "historical-change");
    assert.equal(historical.status, "semantic_review_required");
    assert.deepEqual(historical.changed, [{ status: "M", path: "packages/core/src/backend.ts" }]);

    await writeTrigger(value.docs, ["packages/core/src/backend.ts", "packages/core/src/document-write-policy.ts"]);
    await writeFile(join(value.source, "packages/core/src/document-write-policy.ts"), "export const policy = 2;\n");
    const policyHead = await commit(value.source, "change mutation write policy");
    const policyImpact = await architectureImpact({ root: value.docs, source: value.source, head: policyHead });
    assert.equal(policyImpact.status, "semantic_review_required");
    assert.deepEqual(policyImpact.pages[0].matches, [
      { status: "M", path: "packages/core/src/backend.ts" },
      { status: "M", path: "packages/core/src/document-write-policy.ts" },
    ]);

    await writeTrigger(value.docs, [
      "packages/core/src/backend.ts",
      "packages/core/src/document-write-policy.ts",
      "packages/board-git/src/porcelain.ts",
    ]);
    await writeFile(join(value.source, "packages/board-git/src/porcelain.ts"), "export const push = 2;\n");
    const porcelainHead = await commit(value.source, "change board-git porcelain");
    const porcelainImpact = await architectureImpact({ root: value.docs, source: value.source, change: porcelainHead });
    assert.equal(porcelainImpact.status, "semantic_review_required");
    assert.deepEqual(porcelainImpact.pages[0].matches, [
      { status: "M", path: "packages/board-git/src/porcelain.ts" },
    ]);
  } finally {
    await rm(value.root, { recursive: true, force: true });
  }
});

test("broken anchors, mixed citation pins, and unmatched or unsafe triggers fail closed", async () => {
  const value = await fixture();
  const page = join(value.docs, ".superbee/architecture/mutation.md");
  try {
    await writeFile(page, architecturePage(value.pin, { anchor: "L2-L9" }));
    await assert.rejects(checkArchitecture({ root: value.docs, source: value.source }), /line range is invalid/);

    await writeFile(join(value.source, "README.md"), "next\n");
    const other = await commit(value.source, "other commit");
    await writeFile(page, architecturePage(value.pin, { citationSha: other }));
    await assert.rejects(checkArchitecture({ root: value.docs, source: value.source }), /different source commit/);

    await writeFile(page, architecturePage(value.pin));
    await writeTrigger(value.docs, ["packages/server/src/*.ts"]);
    await assert.rejects(checkArchitecture({ root: value.docs, source: value.source }), /matches no regular file/);

    await writeTrigger(value.docs, ["../packages/core/src/backend.ts"]);
    await assert.rejects(checkArchitecture({ root: value.docs, source: value.source }), /invalid source path/);

    await writeTrigger(value.docs, ["packages/core/src/backend.ts"]);

    await writeFile(page, architecturePage(value.pin).replace(
      "# Evidence",
      `# Evidence\n\n[floating](https://github.com/Holaxis-ai/superbee/blob/main/packages/core/src/backend.ts#L1)`,
    ));
    await assert.rejects(checkArchitecture({ root: value.docs, source: value.source }), /noncanonical or floating/);

    await writeFile(page, architecturePage(value.pin).replace(
      "# Evidence",
      `# Evidence\n\n[case-variant floating](https://github.com/holaxis-ai/superbee/blob/main/packages/core/src/backend.ts#L1)`,
    ));
    await assert.rejects(checkArchitecture({ root: value.docs, source: value.source }), /noncanonical or floating/);

    await writeFile(page, architecturePage(value.pin).replace("# Evidence", `# Evidence\n\n[missing anchor](https://github.com/Holaxis-ai/superbee/blob/${value.pin}/packages/core/src/backend.ts)`));
    await assert.rejects(checkArchitecture({ root: value.docs, source: value.source }), /noncanonical or floating/);

    await writeFile(
      join(value.docs, ".superbee/maintenance/documentation-triggers/mutation.md"),
      triggerDocument().replace("- `packages/core/src/backend.ts`", "- `packages/core/src/backend.ts`\n- packages/core/src/ignored.ts"),
    );
    await assert.rejects(checkArchitecture({ root: value.docs, source: value.source }), /invalid Source paths entry/);
  } finally {
    await rm(value.root, { recursive: true, force: true });
  }
});

test("branched releases compare the pinned tree with the target, including changes only on the pin branch", async () => {
  const value = await fixture();
  try {
    const backend = "packages/core/src/backend.ts";
    const released = "export const one = 3;\nexport const two = 2;\n";
    await writeFile(join(value.source, backend), released);
    const pin = await commit(value.source, "prepare release on a side branch");
    await writeFile(join(value.docs, ".superbee/sources/superbee-codebase-main.md"), sourceDocument(pin));
    await writeFile(join(value.docs, ".superbee/architecture/mutation.md"), architecturePage(pin));

    const options = { root: value.docs, source: value.source };
    await assert.rejects(architectureImpact({ ...options, head: value.pin }), /precedes source pin/);
    await git(value.source, "checkout", "--detach", value.pin);
    await writeFile(join(value.source, "README.md"), "later main branch\n");
    const head = await commit(value.source, "continue development without merging the release");
    const result = await architectureImpact({ ...options, head });
    assert.equal(result.mode, "diverged");
    assert.equal(result.base, pin);
    assert.equal(result.status, "semantic_review_required");
    assert.deepEqual(result.changed, [{ status: "M", path: "README.md" }, { status: "M", path: backend }]);
    assert.deepEqual(result.pages, [{ id: "architecture/mutation", matches: [{ status: "M", path: backend }] }]);

    await writeFile(join(value.source, backend), released);
    const equivalent = await commit(value.source, "independently adopt the release change");
    const aligned = await architectureImpact({ ...options, head: equivalent });
    assert.equal(aligned.status, "no_impact");
    assert.deepEqual(aligned.changed, [{ status: "M", path: "README.md" }]);
  } finally {
    await rm(value.root, { recursive: true, force: true });
  }
});

test("wrong repository identity and unrelated histories never report no impact", async () => {
  const value = await fixture();
  try {
    await git(value.source, "remote", "set-url", "origin", "https://github.com/example/not-superbee.git");
    await assert.rejects(checkArchitecture({ root: value.docs, source: value.source }), /does not match/);
    await git(value.source, "remote", "set-url", "origin", "https://github.com/Holaxis-ai/superbee.git");

    const tree = await git(value.source, "rev-parse", `${value.pin}^{tree}`);
    const divergent = (await run("git", ["-C", value.source, "commit-tree", tree, "-m", "unrelated root"], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Architecture test",
        GIT_AUTHOR_EMAIL: "architecture@example.test",
        GIT_COMMITTER_NAME: "Architecture test",
        GIT_COMMITTER_EMAIL: "architecture@example.test",
      },
    })).stdout.trim();
    await assert.rejects(
      architectureImpact({ root: value.docs, source: value.source, head: divergent }),
      /no common ancestor/,
    );
  } finally {
    await rm(value.root, { recursive: true, force: true });
  }
});

test("a code-backed architecture page cannot silently leave source governance", async () => {
  const value = await fixture();
  try {
    await writeFile(
      join(value.docs, ".superbee/architecture/sentinel.md"),
      architecturePage(value.pin),
    );
    const omitted = architecturePage(value.pin).replace(
      "\n[pinned implementation evidence](../sources/superbee-codebase-main.md)",
      "",
    );
    await writeFile(join(value.docs, ".superbee/architecture/mutation.md"), omitted);
    await assert.rejects(
      checkArchitecture({ root: value.docs, source: value.source }),
      /cites Superbee code without the governing Source link/,
    );
  } finally {
    await rm(value.root, { recursive: true, force: true });
  }
});
