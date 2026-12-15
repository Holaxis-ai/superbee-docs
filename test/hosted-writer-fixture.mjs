// Loaded only by the isolated CLI subprocess. Serve one document and persist its
// request identity across invocations so a second sync cannot silently send it twice.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { headsDigest } from "@superbee/core";
import { exportHost, exportPages } from "./hosted-export-fixture.mjs";

const bundleId = "notes";
const id = "notes/one";
const root = "---\nokf_version: '0.2'\n---\n# Notes\n";
const sha = (text) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const note = (body) => `---\ntype: Note\n---\n${body}`;
const pages = exportPages({ "index.md": root, [`${id}.md`]: note("one\n") }, 2, { bundleId });

globalThis.fetch = exportHost(null, { pages, answer(request, input) {
  const saved = existsSync("saved.json") && JSON.parse(readFileSync("saved.json", "utf8"));
  const body = saved ? saved.body : "one\n";
  const document = { id, frontmatter: { type: "Note" }, body };
  const version = sha(note(body));
  const heads = [{ id, version }];
  const digest = headsDigest(heads);
  const headers = { etag: JSON.stringify(digest), "x-superbee-root-version": sha(root) };
  const requestId = request.headers.get("x-superbee-write-request");
  const binding = request.headers.get("x-superbee-checkout");
  switch (new URL(request.url).pathname) {
    case "/sync/v1/bundles":
      return Response.json({ ok: true, operationId: "bundles.list.v1", data: { bundles: [
        { bundleId, name: "Notes", purpose: "", domains: [], lifecycle: "active", sensitivity: "private" },
      ] } });
    case "/sync/v1/capabilities":
      return Response.json({ heads: true, snapshot: true, operations: true, operationsRetentionMs: 2592000000,
        bound: { documents: 1000, bytes: 1048576 }, root: { content: root, version: sha(root) } });
    case "/sync/v1/heads":
      return Response.json({ count: 1, digest, heads }, { headers });
    case "/sync/v1/snapshot":
      return new Response([{ kind: "snapshot", count: 1, digest }, { kind: "doc", version, ...document },
        { kind: "end", count: 1 }].map((row) => JSON.stringify(row)).join("\n") + "\n",
      { headers: { ...headers, "content-type": "application/x-ndjson" } });
    case "/sync/v1/run":
    case "/sync/v1/read":
      return Response.json({ ok: true, operationId: "documents.read.v1", data: { document, version } });
    case "/sync/v1/replace": {
      // The current hosted receipt includes a link report even for a document without links.
      const result = { ok: true, operationId: "documents.replace.v1", data: {
        bundleId, documentId: id, version: sha(note(input.body)), changed: true,
        links: { count: 0, targets: [], truncated: false },
      } };
      writeFileSync("saved.json", JSON.stringify({ requestId, binding, result, body: input.body }), { flag: "wx" });
      if (process.env.DROP_REPLY) throw new TypeError("response lost");
      return Response.json(result, { headers: { "x-superbee-write-settled": requestId } });
    }
    case "/sync/v1/outcome":
      if (!process.env.DROP_REPLY || requestId !== saved.requestId || binding !== saved.binding) return new Response(null, { status: 400 });
      return Response.json({ schemaVersion: 1, requestId, binding, status: "committed", result: saved.result,
        content: { encoding: "base64", version, bytes: Buffer.from(note(body)).toString("base64") } });
  }
} }).fetch;
