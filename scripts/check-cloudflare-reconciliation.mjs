// Describe the site and inspect the artifact offline. Only Portal's action receives deploy access.
import { appendFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { assertContentRevisionV1 } from "@superbee/portal";
import { hostedContentRevisionV1 } from "@superbee/portal/release/v1";
import { inspectCloudflareDesiredState } from "@superbee/portal-cloudflare/reconcile";
import manifest from "../package.json" with { type: "json" };
import { HOSTED_ASK_EFFECTIVE_OBSERVATION } from "./hosted-ask-config.mjs";
import { HOSTED_CONTENT } from "./hosted-config.mjs";

export const DOCUMENTATION_CLOUDFLARE_TARGET_V1 = Object.freeze({
  cwd: ".",
  artifactDirectory: "dist",
  staticAssetsDirectory: "deploy",
  liveUrl: "https://docs.getsuperbee.com/",
  targetId: "cloudflare:workers:superbee-docs:production",
  wranglerConfigPath: "wrangler.jsonc",
  wrapperPath: "scripts/cloudflare-worker.mjs",
  providerIdentity: Object.freeze({ accountId: "454536c8fb003eaa679b986bd11dfe49", workerName: "superbee-docs" }),
});

function pin(name) {
  const version = manifest.dependencies[name];
  if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error(`${name} must be pinned to one exact release`);
  return `${name}@${version}`;
}

export function releaseInputs({ GITHUB_REPOSITORY: repository, GITHUB_SHA: commit, CONTENT_REVISION: revision }) {
  if (!repository || !/^[^/\s]+\/[^/\s]+$/u.test(repository) || !/^[0-9a-f]{40}$/u.test(commit)) {
    throw new Error("invalid site repository or commit");
  }
  if (!/^(0|[1-9][0-9]*)$/u.test(revision)) throw new Error("a verified content revision is required");
  const content = hostedContentRevisionV1({
    origin: HOSTED_CONTENT.gateway, workspace: HOSTED_CONTENT.workspace, bundle: HOSTED_CONTENT.bundleId,
  }, Number(revision));
  assertContentRevisionV1(content);
  return {
    content,
    site: { repository, commit, configPath: "portal.config.json" },
    toolchain: {
      superbee: pin("superbee"),
      portal: pin("@superbee/portal"),
      action: `${pin("@superbee/portal")}/action/reconcile-cloudflare+${pin("@superbee/portal-cloudflare")}`,
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const target = DOCUMENTATION_CLOUDFLARE_TARGET_V1;
  const provenance = process.argv.includes("--release-inputs") ? releaseInputs(process.env) : undefined;
  const desired = await inspectCloudflareDesiredState({ ...target, cwd: process.cwd() }, { provenance });
  if (provenance) {
    await writeFile("release-inputs.json", JSON.stringify(provenance, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await appendFile(process.env.GITHUB_OUTPUT, [
      `target=${JSON.stringify(target)}`,
      `observation=${JSON.stringify(HOSTED_ASK_EFFECTIVE_OBSERVATION)}`,
      `provenance=${JSON.stringify(provenance)}`, "",
    ].join("\n"));
  }
  console.log(JSON.stringify({ ok: true, desired }, null, 2));
}
