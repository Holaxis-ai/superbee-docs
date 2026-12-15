import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { releaseInputs } from "../scripts/check-cloudflare-reconciliation.mjs";

const release = {
  GITHUB_REPOSITORY: "Holaxis-ai/superbee-docs",
  GITHUB_SHA: "a".repeat(40),
  CONTENT_REVISION: "514",
};

test("the action receives the verified Hosted revision, Git site and exact installed tools", async () => {
  const { dependencies } = JSON.parse(await readFile("package.json", "utf8"));
  const { site, content, toolchain } = releaseInputs(release);
  assert.deepEqual(site, { repository: release.GITHUB_REPOSITORY, commit: release.GITHUB_SHA, configPath: "portal.config.json" });
  assert.deepEqual(content, { kind: "hosted", origin: "https://mcp.getsuperbee.com", bundle: "holaxis-sites/superbee-docs", revision: 514 });
  assert.equal(toolchain.superbee, `superbee@${dependencies.superbee}`);
  assert.equal(toolchain.portal, `@superbee/portal@${dependencies["@superbee/portal"]}`);
  assert.ok(toolchain.action.includes(`@superbee/portal-cloudflare@${dependencies["@superbee/portal-cloudflare"]}`));
});

test("malformed inputs cannot become a deployment request", () => {
  assert.equal(releaseInputs({ ...release, CONTENT_REVISION: "0" }).content.revision, 0);
  for (const revision of [undefined, "", "-1", "1.5", "02", "9007199254740992"]) {
    assert.throws(() => releaseInputs({ ...release, CONTENT_REVISION: revision }), /revision/i);
  }
  assert.throws(() => releaseInputs({ ...release, GITHUB_SHA: "main" }), /commit/);
  assert.throws(() => releaseInputs({ ...release, GITHUB_REPOSITORY: "missing-owner" }), /repository/);
});

test("the workflow separates build from credentials and serializes durable reconciliation", async () => {
  const workflow = await readFile(".github/workflows/verify-production.yml", "utf8");
  assert.match(workflow, /jobs:\n  redispatch:[\s\S]+\n  acquire:[\s\S]+\n  build:[\s\S]+\n  reconcile:/u);
  assert.match(workflow, /cancel-in-progress: false/u);
  assert.match(workflow, /cron: "17 9 \* \* \*"/u);
  assert.match(workflow, /actions\/upload-artifact@[0-9a-f]{40}[\s\S]+path: dist/u);
  assert.match(workflow, /actions\/download-artifact@[0-9a-f]{40}[\s\S]+path: dist/u);
  // Uploaded by build, downloaded by reconcile and the actual called Ask-source leaf.
  const leaf = await readFile(".github/workflows/hosted-workload.yml", "utf8");
  const askJob = workflow.slice(workflow.indexOf("\n  ask-source:\n"));
  assert.match(askJob, /uses: \.\/\.github\/workflows\/hosted-workload\.yml/u);
  assert.match(askJob, /with:\n +mode: ask-source\n/u);
  const restored = leaf.slice(leaf.indexOf("      - name: Restore the exact completed Portal artifact"), leaf.indexOf("      - name: Publish the artifact"));
  assert.match(restored, /if: inputs\.mode == 'ask-source'/u);
  assert.match(restored, /actions\/download-artifact@[0-9a-f]{40}/u);
  assert.match(restored, /name: superbee-docs-portal-\$\{\{ github\.sha \}\}\n +path: dist/u);
  assert.doesNotMatch(restored, /run-id:|artifact-ids:/u);
  assert.equal((workflow.match(/name: superbee-docs-portal-\$\{\{ github\.sha \}\}/gu) ?? []).length, 2);
  assert.equal((leaf.match(/name: superbee-docs-portal-\$\{\{ github\.sha \}\}/gu) ?? []).length, 1);
  assert.match(workflow, /name: superbee-docs-portal-\$\{\{ github\.sha \}\}[\s\S]+overwrite: true/u);
  assert.doesNotMatch(workflow, /superbee-docs-portal-\$\{\{ github\.sha \}\}-\$\{\{ github\.run_attempt \}\}/u);
  // Only a dispatch (including the redispatch after a push to main) publishes; the schedule only probes.
  assert.ok(workflow.includes("mode: ${{ github.event_name == 'schedule' && 'probe' || 'deploy' }}\n"), "scheduled runs probe");
  assert.match(workflow, /uses: \.\/node_modules\/@superbee\/portal\/action\/reconcile-cloudflare/u);
  assert.match(workflow, /effective-observation: \$\{\{ steps\.site\.outputs\.observation \}\}/u);
  assert.match(workflow, /provenance-json: \$\{\{ steps\.site\.outputs\.provenance \}\}/u);
  assert.match(workflow, /if: always\(\)[\s\S]+cloudflare-reconciliation-receipt\.json[\s\S]+production-verification-receipt\.json/u);
  assert.match(workflow, /git fetch --no-tags origin main[\s\S]+observed-commit: \$\{\{ steps\.desired\.outputs\.commit/u);
  assert.equal((workflow.match(/CLOUDFLARE_API_TOKEN:/gu) ?? []).length, 2);
  assert.match(workflow, /if: steps\.preflight\.outcome == 'success'/u);
  assert.match(workflow, /test "\$PREFLIGHT_OUTCOME" = success/u);
  const buildJob = workflow.slice(workflow.indexOf("  build:"), workflow.indexOf("  reconcile:"));
  assert.doesNotMatch(buildJob, /CLOUDFLARE/u);
  assert.match(buildJob, /NODE_AUTH_TOKEN: \$\{\{ secrets\.SUPERBEE_NPM_READ_TOKEN \}\}/u);
  assert.equal((buildJob.match(/secrets\./gu) ?? []).length, 1);
  assert.doesNotMatch(workflow, /npx wrangler deploy(?:\s|$)/u);
});
