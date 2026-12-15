// Each wake is an authenticated observation of the same bundle. Stale or duplicate
// observations must neither regress the target nor postpone an existing alarm.
export function observe(state, revision, now) {
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("Invalid revision");
  if (revision > state.target) {
    state.target = revision;
    state.quietUntil = now + 90_000;
  }
  state.observed = now;
}

// Dispatch never advances the verified cursor. A successful publication may have
// exported a later revision than the one that woke us.
export async function advance(state, prepare, client, now, persist = async () => {}) {
  // A dispatch can succeed even if its response is lost. Recover the same run
  // before attempting another dispatch, including after an object restart.
  if (state.pending) {
    const id = await client.find(state.pending.request);
    if (id) {
      state.run = { ...state.pending, id };
      delete state.pending;
      return;
    }
    delete state.pending;
  }
  if (state.run) {
    const result = await client.result(state.run.id, state.run.prepare);
    if (result === "running") return;
    const { target, prepare: rehearsal } = state.run;
    delete state.run;
    if (rehearsal && result === "prepared") state.prepared = target;
    else if (!rehearsal && Number.isSafeInteger(result) && result >= target) state.published = result;
    else throw new Error("No publication proof");
    state.failures = 0;
  }
  const through = prepare ? state.prepared : state.published;
  if (state.target <= through || now < state.quietUntil || now - state.observed > 180_000) return;
  state.pending = { request: crypto.randomUUID(), target: state.target, prepare };
  await persist(state);
  const id = await client.start(prepare, state.pending.request);
  state.run = { ...state.pending, id };
  delete state.pending;
}
