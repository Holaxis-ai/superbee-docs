import { createBundlePublisherV1 } from "@superbee/portal/release-ticker/v1";
import { repositoryId } from "./github.mjs";

export const publication = {
  repository: "Holaxis-ai/superbee-docs", repositoryId: Number(repositoryId),
  workflow: "verify-production.yml", titlePrefix: "Docs publication ",
  inputs: mode => ({ prepare_only: mode === "prepare" }),
  proof(jobs, mode, requested) {
    if (mode === "prepare") return jobs.some(job => job.name === "acquire / hosted workload") ? requested : undefined;
    const matches = jobs.map(job => /^Reconcile Docs revision (\d+)$/.exec(job.name)).filter(Boolean);
    if (matches.length === 1) return [Number(matches[0][1])];
  },
};
export const publisher = createBundlePublisherV1(publication);

// Keep the live single-bundle storage format readable in both directions,
// including a dispatch that was in flight during deployment or rollback.
export function docsStorage(storage, baseline) {
  if (!Number.isSafeInteger(baseline) || baseline < 0) throw Error("Missing baseline");
  return {
    async get(key) {
      const s = await storage.get(key) ?? { target: baseline, published: baseline, prepared: -1 };
      const work = s.run ?? s.pending;
      return {
        target: [s.target], publish: [s.published], prepare: s.prepared >= 0 ? [s.prepared] : undefined,
        quiet: s.quietUntil, observed: s.observed, check: s.checkAt, retry: s.retryAt, failures: s.failures,
        pending: work && { id: work.id, request: work.request, kind: work.prepare ? "prepare" : "publish", target: [work.target] },
      };
    },
    put(key, s) {
      const work = s.pending;
      return storage.put(key, {
        target: s.target[0], published: s.publish[0], prepared: s.prepare?.[0] ?? -1,
        quietUntil: s.quiet ?? 0, observed: s.observed, checkAt: s.check, retryAt: s.retry, failures: s.failures ?? 0,
        [work?.id ? "run" : "pending"]: work && {
          id: work.id, request: work.request, prepare: work.kind === "prepare", target: work.target[0],
        },
      });
    },
    setAlarm: at => storage.setAlarm(at),
  };
}
