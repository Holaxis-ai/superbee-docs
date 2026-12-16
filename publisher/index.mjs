import { WorkerEntrypoint, DurableObject } from "cloudflare:workers";
import { installationToken, repositoryId } from "./github.mjs";
import { docsStorage, publication, publisher } from "./revisions.mjs";

// Only a service binding can call this entrypoint. There is no public fetch handler.
export default class Publisher extends WorkerEntrypoint {
  async wake(signal) {
    if (signal.repositoryId !== repositoryId || signal.workflow !== publication.workflow ||
        !this.env.WORKLOAD_ID || signal.appId !== this.env.WORKLOAD_ID) throw new Error("Unrecognized subscriber");
    if (!["prepare", "publish"].includes(this.env.MODE)) return;
    const stream = this.env.REVISIONS.getByName(this.env.WORKLOAD_ID);
    await stream.observe(signal.revision);
  }
}

export class Revisions extends DurableObject {
  get progress() {
    return docsStorage(this.ctx.storage, Number(this.env.VERIFIED_BASELINE));
  }

  observe(revision) {
    return this.ctx.blockConcurrencyWhile(() =>
      publisher.observe(this.progress, this.env.MODE, [revision]));
  }

  alarm() {
    return this.ctx.blockConcurrencyWhile(() =>
      publisher.alarm(this.progress, this.env.MODE, () => installationToken(this.env)));
  }
}
