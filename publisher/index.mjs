import { WorkerEntrypoint, DurableObject } from "cloudflare:workers";
import { github, repositoryId, workflow } from "./github.mjs";
import { observe, advance } from "./revisions.mjs";

// Only a service binding can call this entrypoint. There is no public fetch handler.
export default class Publisher extends WorkerEntrypoint {
  async wake(signal) {
    if (signal.repositoryId !== repositoryId || signal.workflow !== workflow ||
        !this.env.WORKLOAD_ID || signal.appId !== this.env.WORKLOAD_ID) throw new Error("Unrecognized subscriber");
    if (!["prepare", "publish"].includes(this.env.MODE)) return;
    const stream = this.env.REVISIONS.getByName(this.env.WORKLOAD_ID);
    await stream.observe(signal.revision);
  }
}

export class Revisions extends DurableObject {
  async observe(revision) {
    const baseline = Number(this.env.VERIFIED_BASELINE);
    if (!Number.isSafeInteger(baseline) || baseline < 0) throw new Error("Missing baseline");
    const state = await this.ctx.storage.get("progress") ??
      { target: baseline, published: baseline, prepared: -1, quietUntil: 0, failures: 0 };
    observe(state, revision, Date.now());
    await this.ctx.storage.put("progress", state);
    await this.schedule(state);
  }

  async schedule(state) {
    const through = this.env.MODE === "prepare" ? state.prepared : state.published;
    if (!state.run && state.target <= through) return;
    const now = Date.now();
    // After a failure or a long release, require a fresh signal from Hosted
    // before dispatching again. A revoked workload stops receiving signals.
    if (!state.run && now - state.observed > 180_000) return;
    const due = Math.max(state.retryAt ?? 0, state.run ? state.checkAt : state.quietUntil);
    await this.ctx.storage.setAlarm(Math.max(due, now + 1000));
  }

  async alarm() {
    if (!["prepare", "publish"].includes(this.env.MODE)) return;
    await this.ctx.blockConcurrencyWhile(async () => {
      const state = await this.ctx.storage.get("progress");
      if (!state) return;
      const now = Date.now();
      try {
        if (now >= (state.retryAt ?? 0)) {
          const client = await github(this.env);
          await advance(state, this.env.MODE === "prepare", client, now, s => this.ctx.storage.put("progress", s));
          state.checkAt = now + 60_000;
        }
      } catch {
        // A lost response can hide a successful POST. Never retry it immediately.
        state.failures = Math.min(6, state.failures + 1);
        state.retryAt = now + 300_000 * 2 ** (state.failures - 1);
        console.warn("Publication unconfirmed. Waiting for reconciliation.");
      }
      await this.ctx.storage.put("progress", state);
      await this.schedule(state);
    });
  }
}
