import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { AGENT_RATE_LIMIT, AGENT_RATE_LIMIT_BINDING, AGENT_SECRET_BINDING } from "../scripts/agent-access-config.mjs";

// A fresh handler per test: the endpoint keeps its binding and verified artifact for the life of
// an isolate, as in production, so a test that swaps the environment needs its own instance.
let instance = 0;
const workers = new WeakMap();
const send = async (env, request) => {
  if (!workers.has(env)) workers.set(env, (await import(`../scripts/cloudflare-worker.mjs?instance=${instance += 1}`)).default);
  return workers.get(env).fetch(request, env);
};

// The Worker runs here exactly as Wrangler runs it, in front of the assembled `deploy` directory
// that wrangler.jsonc names as the static-assets directory (a test below checks that). Only the two Cloudflare bindings are stand-ins: the
// static-assets binding reads `deploy`, and the rate limiter admits a fixed number of calls. The
// secret is a dummy; the live one is the owner's `wrangler secret put AGENT_IP_HASH_SECRET`.
const TYPES = new Map([[".json", "application/json"], [".html", "text/html"], [".js", "text/javascript"],
  [".css", "text/css"], [".txt", "text/plain"], [".xml", "application/xml"], [".md", "text/markdown"],
  [".svg", "image/svg+xml"], [".png", "image/png"]]);

function environment(allowed = Infinity) {
  let used = 0;
  return {
    ASSETS: {
      async fetch(request) {
        const { pathname } = new URL(request.url);
        const relative = decodeURIComponent(pathname).replace(/^\/+/u, "") || "index.html";
        const candidates = [relative, path.join(relative, "index.html"), `${relative}.html`];
        for (const candidate of candidates) {
          if (candidate.includes("..")) break;
          try {
            const bytes = await readFile(path.join("deploy", candidate));
            return new Response(bytes, { headers: { "Content-Type": TYPES.get(path.extname(candidate)) ?? "application/octet-stream" } });
          } catch { /* try the next candidate */ }
        }
        return new Response("Not found", { status: 404 });
      },
    },
    [AGENT_RATE_LIMIT_BINDING]: { async limit() { used += 1; return { success: used <= allowed }; } },
    [AGENT_SECRET_BINDING]: "dummy-local-secret-for-tests-only",
  };
}

const HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };
const rpc = (env, body, headers = HEADERS) => send(env, new Request("https://docs.test/mcp", {
  method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body),
}));
const call = async (env, name, args) => {
  const response = await rpc(env, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  assert.equal(response.status, 200);
  const { result } = await response.json();
  return { isError: result.isError === true, data: JSON.parse(result.content[0].text) };
};

test("initialize names the Docs server", async () => {
  const response = await rpc(environment(), { jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  assert.equal(response.status, 200);
  const { result } = await response.json();
  assert.equal(result.serverInfo.name, "superbee-docs");
  assert.equal(result.serverInfo.websiteUrl, "https://docs.getsuperbee.com");
});

test("tools/list serves exactly the five read-only site tools", async () => {
  const response = await rpc(environment(), { jsonrpc: "2.0", id: 2, method: "tools/list" });
  const { result } = await response.json();
  assert.deepEqual(result.tools.map((tool) => tool.name).sort(),
    ["inspect_bundle", "query_documents", "read_bundle_graph", "read_document", "search_documents"]);
  for (const tool of result.tools) assert.equal(tool.annotations.readOnlyHint, true, tool.name);
});

test("one search, one read and one graph read answer from the published artifact", async () => {
  const env = environment();
  const inspected = await call(env, "inspect_bundle", {});
  assert.equal(inspected.isError, false);
  assert.equal(inspected.data.data.bundle.bundleId, "superbee-docs");

  const searched = await call(env, "search_documents", { query: "install superbee", limit: 3 });
  assert.equal(searched.isError, false);
  assert.ok(searched.data.data.hits.length > 0, "search finds documents");

  const read = await call(env, "read_document", { documentId: "learn/start-here" });
  assert.equal(read.isError, false);
  assert.equal(read.data.data.document.id, "learn/start-here");
  assert.match(read.data.data.document.body, /Superbee/u);

  const graph = await call(env, "read_bundle_graph", {});
  assert.equal(graph.isError, false);
  assert.equal(graph.data.data.bundleId, "superbee-docs");
});

test("answers carry the real page URL for a document with a page and none for one without", async () => {
  const env = environment();
  const read = await call(env, "read_document", { documentId: "get-started/install-and-setup" });
  assert.equal(new URL(read.data.data.document.url).pathname, "/docs/get-started/install-and-setup/");
  const searched = await call(env, "search_documents", { query: "install superbee", limit: 3 });
  const hit = searched.data.data.hits.find((row) => row.id === "get-started/install-and-setup");
  assert.equal(new URL(hit.url).pathname, "/docs/get-started/install-and-setup/");
  // A bundle document the site renders no page for: no URL, not a guessed one.
  const pageless = await call(env, "read_document", { documentId: "conventions/documentation-publication" });
  assert.equal(pageless.isError, false);
  assert.equal(pageless.data.data.document.id, "conventions/documentation-publication");
  assert.equal("url" in pageless.data.data.document, false);
  // Every URL the endpoint hands out serves a page.
  const listed = await call(env, "query_documents", { limit: 100 });
  const withUrl = listed.data.data.documents.filter((row) => row.url);
  assert.ok(withUrl.length > 0 && withUrl.length < listed.data.data.documents.length);
  for (const row of withUrl) {
    const page = await send(env, new Request(new URL(new URL(row.url).pathname, "https://docs.test")));
    assert.equal(page.status, 200, row.url);
  }
});

test("the GET API and OpenAPI answer, and search is POST only", async () => {
  const env = environment();
  const query = await send(env, new Request("https://docs.test/api/v1/query_documents?prefix=learn/&limit=2"));
  assert.equal(query.status, 200);
  assert.equal((await query.json()).ok, true);
  const openapi = await send(env, new Request("https://docs.test/api/v1/openapi.json"));
  assert.equal(openapi.status, 200);
  assert.equal((await openapi.json()).openapi, "3.1.0");
  const search = await send(env, new Request("https://docs.test/api/v1/search_documents", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "portal", limit: 1 }),
  }));
  assert.equal(search.status, 200);
  // A visitor's query never goes in a URL.
  const getSearch = await send(env, new Request("https://docs.test/api/v1/search_documents?query=portal"));
  assert.equal(getSearch.status, 405);
});

test("a batch of nine is refused, eight is answered, an oversized body is refused", async () => {
  const env = environment();
  const batch = (count) => Array.from({ length: count }, (_, id) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "inspect_bundle", arguments: {} } }));
  const legacy = { ...HEADERS, "mcp-protocol-version": "2025-03-26" };
  const eight = await rpc(env, batch(8), legacy);
  assert.equal(eight.status, 200);
  const answers = await eight.json();
  assert.ok(Array.isArray(answers), "a batch is answered with an array");
  assert.equal(answers.length, 8, "every request in the batch is answered");
  assert.deepEqual(answers.map((answer) => answer.id).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal((await rpc(env, batch(9), legacy)).status, 400);
  assert.equal((await rpc(env, "x".repeat(70 * 1024))).status, 413);
});

test("over the limit answers 429 with Retry-After and pages keep answering", async () => {
  const env = environment(1);
  assert.equal((await rpc(env, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 200);
  const limited = await rpc(env, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  for (const pathname of ["/", "/llms.txt", "/sitemap.xml"]) {
    const page = await send(env, new Request(`https://docs.test${pathname}`));
    assert.equal(page.status, 200, pathname);
  }
});

test("without the rate-limit binding the endpoint is off and pages are untouched", async () => {
  const env = environment();
  delete env[AGENT_RATE_LIMIT_BINDING];
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const response = await rpc(env, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    // Falls through to the site, which answers a POST to /mcp as it would any other path.
    assert.equal(response.status, 405);
    assert.equal((await send(env, new Request("https://docs.test/"))).status, 200);
  } finally { console.warn = originalWarn; }
});

test("wrangler.jsonc and the Worker agree on the binding names, the limit and the asset directory", async () => {
  const wrangler = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
  const limiter = wrangler.ratelimits.filter((entry) => entry.name === AGENT_RATE_LIMIT_BINDING);
  assert.equal(limiter.length, 1, `wrangler.jsonc declares exactly one ${AGENT_RATE_LIMIT_BINDING} binding`);
  assert.equal(limiter[0].simple.limit, AGENT_RATE_LIMIT.requests);
  assert.equal(limiter[0].simple.period, AGENT_RATE_LIMIT.seconds);
  assert.equal(wrangler.assets.directory, "./deploy", "production serves `deploy`, which these tests read");
  assert.ok(wrangler.compatibility_flags.includes("nodejs_compat"));
  for (const route of ["/mcp", "/mcp/", "/api/v1", "/api/v1/*"]) {
    assert.ok(wrangler.assets.run_worker_first.includes(route), `${route} runs the Worker first`);
  }
});

// The former local assistant cannot be re-enabled by stale settings or credentials. Its class is
// deliberately deleted; only the service binding may answer assistant requests.
test("the local assistant is retired and missing Hosted bindings fail closed", async () => {
  const worker = await import(`../scripts/cloudflare-worker.mjs?instance=${instance += 1}`);
  const wrangler = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
  assert.equal("SuperbeeAssistant" in worker, false);
  assert.deepEqual(wrangler.durable_objects?.bindings ?? [], []);
  assert.deepEqual(wrangler.migrations.at(-1), {
    tag: "superbee-assistant-retired-v2", deleted_classes: ["SuperbeeAssistant"],
  });
  assert.ok(wrangler.assets.run_worker_first.includes("/__superbee/assistant/*"));
  const env = { ...environment(), SUPERBEE_ASSISTANT_ENABLED: "true", ANTHROPIC_API_KEY: "unused-dummy-key" };
  const config = await worker.default.fetch(new Request("https://docs.getsuperbee.com/__superbee/assistant/v1/config"), env);
  assert.equal(config.status, 503);
  assert.deepEqual(await config.json(), { ok: false, refused: "assistant_unavailable" });
  assert.equal((await worker.default.fetch(new Request("https://docs.getsuperbee.com/"), env)).status, 200);
});

// Ask Superbee runs in hosted (board design one-ask-public-mode): with the SUPERBEE_ASK binding every
// assistant route goes to hosted's PublicSiteAsk entrypoint unchanged; pages and agent routes do not.
test("assistant routes go to hosted's PublicSiteAsk when the service binding is present", async () => {
  const { HOSTED_ASK_BINDING, HOSTED_ASK_SERVICE } = await import("../scripts/hosted-ask-config.mjs");
  const wrangler = JSON.parse((await readFile("wrangler.jsonc", "utf8")).replace(/^\s*\/\/.*$/gmu, ""));
  assert.deepEqual(wrangler.services, [{ binding: HOSTED_ASK_BINDING, ...HOSTED_ASK_SERVICE }]);
  const forwarded = [];
  const hosted = {
    fetch: async (request) => {
      forwarded.push(request);
      return Response.json({ ok: true, from: "hosted" });
    },
  };
  const env = { ...environment(), [HOSTED_ASK_BINDING]: hosted };
  const worker = (await import(`../scripts/cloudflare-worker.mjs?instance=${instance += 1}`)).default;
  const request = new Request("https://docs.getsuperbee.com/__superbee/assistant/v1/start", {
    method: "POST",
    headers: { Origin: "https://docs.getsuperbee.com", "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
    body: "{}",
  });
  const answer = await worker.fetch(request, env);
  assert.deepEqual(await answer.json(), { ok: true, from: "hosted" });
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0], request, "the request is forwarded as it came, headers and body included");
  // Pages and the agent endpoint are still the site's own: nothing else reaches hosted.
  await worker.fetch(new Request("https://docs.getsuperbee.com/"), env);
  await worker.fetch(new Request("https://docs.getsuperbee.com/api/v1/openapi.json"), env);
  await worker.fetch(new Request("https://docs.getsuperbee.com/__superbee/assistantx"), env);
  assert.equal(forwarded.length, 1);
});

test("config comparison uses only the frozen declaration and preserves disabled responses", async () => {
  const { HOSTED_ASK_BINDING, HOSTED_ASK_CONFIG_ROUTE, HOSTED_ASK_SERVICE, HOSTED_ASK_EFFECTIVE_OBSERVATION } = await import("../scripts/hosted-ask-config.mjs");
  const { DOCUMENTATION_CLOUDFLARE_TARGET_V1 } = await import("../scripts/check-cloudflare-reconciliation.mjs");
  const wrangler = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
  const { validEffectiveSpecificationV1 } = await import("@superbee/portal-cloudflare/reconcile");
  assert.equal(validEffectiveSpecificationV1(HOSTED_ASK_EFFECTIVE_OBSERVATION), true);
  assert.deepEqual(HOSTED_ASK_EFFECTIVE_OBSERVATION.declaration, wrangler.services[0]);
  assert.equal(DOCUMENTATION_CLOUDFLARE_TARGET_V1.providerIdentity.accountId, wrangler.account_id);
  assert.equal(DOCUMENTATION_CLOUDFLARE_TARGET_V1.providerIdentity.workerName, wrangler.name);
  assert.ok(Object.isFrozen(HOSTED_ASK_SERVICE));
  assert.ok(Object.isFrozen(HOSTED_ASK_SERVICE.props));
  const effect = `sha256:${"e".repeat(64)}`;
  const worker = (await import(`../scripts/cloudflare-worker.mjs?instance=${instance += 1}`)).default;
  for (const [rpc, expected] of [
    [{ contract: "public-site-routing-v1", result: "equal" }, "equal"],
    [{ contract: "public-site-routing-v1", result: "different" }, "different"],
    [{ contract: "public-site-routing-v1", result: "unsupported" }, "unknown"],
    [{ contract: "other", result: "equal" }, "unknown"],
    [{ contract: "public-site-routing-v1", result: "equal", private: "not-output" }, "unknown"],
    [Object.assign([], { contract: "public-site-routing-v1", result: "equal" }), "unknown"],
    [new Error("not-output"), "unknown"],
    [null, "unknown"],
    ["absent", "unknown"],
  ]) {
    let comparisons = 0;
    const hosted = {
      async compareRoutingPropsV1(wanted) {
        comparisons++;
        assert.equal(wanted, HOSTED_ASK_SERVICE.props);
        if (rpc instanceof Error) throw rpc;
        return rpc;
      },
      async fetch() { return new Response("disabled", { status: 404, headers: {
        "Set-Cookie": "session=unchanged", "X-Superbee-Effective-Configuration": "v1;spoofed",
        "X-Superbee-Deployment-Effect": "spoofed",
      } }); },
    };
    const env = { [HOSTED_ASK_BINDING]: hosted, SUPERBEE_DEPLOYMENT_EFFECT_DIGEST: effect };
    if (rpc === "absent") delete hosted.compareRoutingPropsV1;
    const response = await worker.fetch(new Request(`https://docs.getsuperbee.com${HOSTED_ASK_CONFIG_ROUTE}?expected=attacker`, {
      headers: { "X-Superbee-Effective-Configuration": "v1;equal", "X-Expected-Props": "attacker", Cookie: "expected=attacker" },
    }), env);
    assert.equal(comparisons, rpc === "absent" ? 0 : 1);
    assert.equal(response.status, 404);
    assert.equal(await response.text(), "disabled");
    assert.equal(response.headers.get("set-cookie"), "session=unchanged");
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("x-superbee-effective-configuration"), `v1;${expected}`);
    assert.equal(response.headers.get("x-superbee-deployment-effect"), effect);
    assert.doesNotMatch([...response.headers].flat().join(" "), /attacker|not-output|spoofed/);
    await worker.fetch(new Request(`https://docs.getsuperbee.com${HOSTED_ASK_CONFIG_ROUTE}`, { method: "POST", body: "{}" }), env);
    assert.equal(comparisons, rpc === "absent" ? 0 : 1, "other methods do not invoke comparison");
  }
});
