# Superbee documentation

This repository contains Superbee's public, source-grounded documentation bundle and the minimal
tooling that publishes it as a human site.

```text
verified product evidence
  -> hosted holaxis-sites/superbee-docs bundle (public content)
  -> one superbee/publication snapshot
  -> codebase-documentation recipe + bundle-native publication model
  -> one Recipe Studio-compiled @superbee/docs-projection projection
  -> Portal site at docs.getsuperbee.com + conventional MkDocs reference output
```

The repository is public by design. Private planning, credentials, security work, and unpublished
communications belong elsewhere.

## Documentation selection

The installed `codebase-documentation` recipe defines Documentation System, Documentation
Publication, Documentation Section, and Documentation Trigger Kinds. Ordinary documents under
`documentation-systems/`, `documentation-publications/`, and `documentation-sections/` own the
renderer-neutral product identity and selection. Sections name ordered primary pages; the
publication names additional public pages that both outputs include outside navigation. Adapters
must not follow links to expand that explicit selection.

`portal.config.json` now carries only the publication identity and target/build overlays such as
brand assets, agent guidance, diagrams, indexing, Views, routes, and deployment settings. Recipe
Studio compiles the installed recipe and the linked bundle records into one projection. It rejects
missing pages, duplicate selection, navigation/support overlap, invalid operational exposure, or
recipe drift before either output is built.

Both outputs publish a bounded `llms.txt` over that exact selection. Documentation pages advertise
their byte-exact Markdown source and the root discovery index; operational maintenance records stay
inspectable in the complete public bundle without entering these curated agent surfaces.

The optional `documentation.guidance` binding carries the document id, heading, and label of one
section of one already-selected page that `llms.txt` quotes as its "when to use" guidance. Only the
pointer lives in configuration. The quoted bytes and every link inside them come from
that published document, so the entry point can never become a second content authority, and the
build fails closed if the heading moves, is duplicated, gains a nested heading or code fence, or
links to something outside the selection. It also refuses any link or markup shape the renderer
cannot resolve into an absolute published URL -- a titled or angle-bracketed inline target, a
reference-style link or its definition, an autolink, a raw HTML element or comment, or an indented
code block -- because a page-relative link copied into `llms.txt` resolves against `/llms.txt`
instead of the page it came from.

## Agent-facing responses

An unknown documentation URL returns a real 404 carrying `404.html`, whose Markdown twin `404.md`
holds the same recovery facts. Both link to the documentation index, `llms.txt`, and the sitemap
with absolute URLs, because a recovery response is served from whatever path the reader requested.
Cloudflare selects those bytes through the `not_found_handling: "404-page"` asset setting.

The Markdown access contract is explicit URLs, not `Accept:` content negotiation. The reviewed
evidence in `research/agent-docs-discovery-surfaces` ruled negotiation a layer violation for this
stack because it would make the edge a second renderer over digest-bound bytes, so the origin serves the
`.md` sibling every page advertises and deliberately emits no `Vary: Accept`. Advertising a
negotiation the origin does not perform would fragment every shared cache in front of it while
changing nothing an agent receives. Portal's production verifier asserts that absence.

Documentation pages carry canonical, Open Graph, Twitter card, and product JSON-LD built only from
the projection's own product facts and this site's URL. No postal address, contact, social image, or
legal identity is emitted here; those facts belong to the public marketing site, which owns them.

## Development

Node.js 22.12 or newer is required.

```bash
node scripts/release-dependency-preflight.mjs
npm ci
npm run content:snapshot
npm run source:sync
npm run portal:build
npm run mkdocs:sync
npm run check
```

`content:snapshot` needs read-only GitHub Actions access through `gh auth login` locally; CI supplies
its read token. It reuses the last successful main production export without hosted credentials.
For a change that spans Hosted content and Git (such as a diagram and its receipt), sync the
content, run `npm run content:prepare` and wait for the GitHub run to succeed before opening the PR.
This exports on trusted `main` without deploying or updating Ask. PR checks use the newest
verified export, including prepared content. Reproduce them locally with
`npm run content:snapshot -- --mode acquired`. A merge exports again, so keep the batch together
and repeat preparation and checks if the content changes.
Content is not tracked in Git; to write it, use a hosted checkout as described in `CLAUDE.md`.

`npm ci` installs the exact Portal and Superbee packages recorded by the lockfile. The source sync
keeps an exact Superbee checkout only for source-grounded architecture checks. The Portal build
captures one source snapshot and compiles the same explicit
documentation selection, brand asset, relationships, and eight
admitted diagrams into one projection consumed by both Portal and MkDocs. The
`@superbee/docs-mkdocs` package
owns the pinned uv command sequence: `mkdocs:sync` installs the exact locked Python environment
once, while `mkdocs:build` and repository checks are frozen and offline. Before changing the source
pin or package versions,
confirm that no `*.apply-intent.json` transaction journal is pending; finish or roll back that
operation with the package version that created it first. Journals
contain local paths and exact recovery preimages and are intentionally ignored by Git.

The adoption is one atomic repository change. If the private compiler or bundle-native model must
be rolled back, revert the adoption commit and run `npm ci`; that restores the prior docs-site/v2
configuration and local adapters together. Do not delete only the installed conventions or model
documents while docs-site/v3 remains active, because compilation intentionally fails closed on a
missing or drifted recipe.

## Release documentation

The private build-only `packages/package-verification` workspace in the Superbee source repository
owns shared subprocess isolation, cleanup, network denial, exact byte/identity comparison, and
bounded dependency metadata reads. This repository imports its generated source snapshot from
`scripts/vendor/package-verification`; product journeys, hosted fixtures, release authority,
authored review, and immutable documentation evidence remain owned here. Portal and the OSS
installed-package proof also consume the same primitives.

`npm run package-verification:check` checks local snapshot bytes and inventory only. The normal CI
gate separately checks out the canonical producer at the exact snapshot commit and invokes its
checker against actual committed bytes before installation. A SHA label and matching digests alone
are not source provenance. Refresh only through the producer's `export.mjs` with an exact clean
checkout and the expected previous commit; never edit vendored files independently. The snapshot's
README documents the command and limited preflight contract. No npm publication is required.

Navigation and maintained pages use the stable `releases/current` and `sources/current-release`
bundle identities. The reader-facing `releases/release-notes` page lists the current release and
immutable prior releases, while migration guidance stays beside it in navigation.

### Check documentation impact before tagging a stable release

In the registered Docs checkout, set `SUPERBEE_SOURCE` to a local OSS checkout at the
reviewed candidate. Run this in Bash. The first check stops if the documented release
already trails npm. In that case capture the missing release with the conductor below
before comparing the next candidate.

```bash
set -euo pipefail
source_dir="${SUPERBEE_SOURCE:?Set SUPERBEE_SOURCE to the OSS checkout}"
audit=$(mktemp -d)
npm run --silent content:run -- npm run --silent docs:release:status -- --fail-on-update > "$audit/status.json"
base=$(node -p "require(process.argv[1]).sourceDiff.base" "$audit/status.json")
candidate=$(git -C "$source_dir" rev-parse --verify 'HEAD^{commit}')
printf 'Reviewing %s to %s\n' "$base" "$candidate"
git -C "$source_dir" diff --no-ext-diff --no-textconv --no-renames --name-only -z "$base" "$candidate" -- > "$audit/paths"
npm run --silent content:run -- npm run --silent docs:impact -- --changed-list "$audit/paths" \
  --event npm-latest --event stable-release-identity --event stable-release-verified > "$audit/impact.json"
node -e 'const {changed,affected}=require(process.argv[1]); console.log(changed.length, "paths", [...new Set(affected.flatMap(row=>row.pages))].sort())' "$audit/impact.json"
printf 'Review inputs in %s\n' "$audit"
```

Review the affected pages against the candidate's help and package exports. Check removed flags,
changed defaults, direct imports and the upgrade path from the documented version. The comparison
reads committed files only. It cannot establish publication or replace the post-release checks.

### Capture published release evidence

The daily release-freshness workflow captures a resumable review packet from public npm `latest`,
the GitHub release, and its exact Git tag. Run the same conductor locally:

```bash
npm run docs:release:prepare
```

The default state directory is `.tmp/release-conductor`. Supply `--state .tmp/<name>` for a fresh
authority check or a different release. Repeating preparation with the same state reuses its frozen
facts and preserves edits. A captured `current` result is historical; use a new state directory to
check whether another release has appeared. `npm run docs:release:status` remains a fresh, read-only
authority probe.

For `update_required`, preparation verifies the tarball's SHA-512 integrity, installs it in an
isolated offline prefix with lifecycle scripts disabled, checks its embedded package/source identity,
and executes the reusable credential-free installed-package journeys before review. Their machine
summary is included in the manifest skeleton and must be retained in reviewed verification.
It diffs the prior stable commit against the released tag, independently of the checkout's newer
`main`, and combines source-path and release-event impacts. An optional `--source <checkout>` uses
an existing public Superbee checkout without changing its files, branch, tags, or object storage.
The conductor checks its origin and rejects a contradictory existing release tag. It refreshes
the released tag and prior commit in a bare cache inside the private state directory, verifies the
dereferenced tag against release evidence, and uses compare-and-swap when admitting its private
ref. A conflicting cached commit or tag object is refused; no ref is force-updated. The
architecture source pin stays independent.

The saved `packet.json` contains evidence and affected pages. `release.json` contains only the
accepted release-manifest fields, with explicit placeholders for authored content. `review.json`
requires a named reviewer and an `updated` or reasoned `no-change` disposition for every affected
page. GitHub notes remain evidence, not automatically accepted reader prose. Download the nightly
workflow's review artifact into `.tmp/release-conductor` on a checkout containing the packet's
commit and matching conductor tools, then continue without repeating discovery:

```bash
# Review evidence, fill .tmp/release-conductor/release.json and review.json,
# and update the affected reader pages through Superbee.
npm run docs:release:finalize
```

Finalize rechecks public release authority, admits the reviewed manifest, runs dependency access
preflight and captured package journeys, then applies and checks under the existing repository
writer lock. It does not author reader prose or select page dispositions. A captured `current`
packet returns `verification: not-performed`; it never substitutes for a successful check.
The separate apply and verify commands remain available for diagnosis and recovery.

Apply pins the package and lockfile, checks their integrity and embedded identity, invokes the
existing Superbee release writer, and rebuilds the CLI reference. It journals each step before
execution. After a failure, inspect `failure.json` and the pending step in `receipt.json`, fix the
cause, and retry the same command. The release writer protects immutable history. Once apply starts,
the reviewed manifest is frozen; changing it requires a new packet. A leftover `.lock` blocks other
writers: confirm the previous process has stopped before removing that single lock directory.
Apply and check also hold `.tmp/.release-apply.lock` so distinct packets cannot mutate one repository
concurrently. Inspect its owner before removing a stale repository lock.

Before a root dependency install or `npm ci`, the read-only preflight uses at most three concurrent
`npm view` commands for direct dependencies and locked transitive dependencies in their scopes
(ten candidates in the current consumer, including its eight `@superbee` packages). Missing or
malformed direct lock entries, inaccessible metadata, and changed locked identities fail before
existing dependencies are removed or docs are changed. Diagnostics contain package identity and
recovery guidance, with no npm output, credentials, config changes, or workstation paths. npm may
maintain its normal metadata cache; the installed tree and dependency manifests are untouched.
Metadata access is a bounded check, not a promise that every transitive download will succeed.
Registry lock entries require both URL and integrity; the reviewed version-only Wrangler row is
an explicit metadata-only exception reported in the preflight result. Conflicting entries for one
exact package version are refused.
The admitted public release tarball, clean `npm ci`, and fresh required CI remain authoritative.

Verify performs the dependency/bootstrap sequence and full repository check. It reuses a successful
receipt only for the same commit, working-tree bytes, Node version, installed dependencies, source
checkout, and built outputs. Changed or missing inputs invalidate reuse; externally symlinked
dependency directories disable reuse. Runtime parity is tested
at the primitive level: evidence capture, review admission, interrupted apply, and receipt reuse.
The check includes `npm run release-package:check`: disposable local CAS/Kind/help/refusal probes
and pinned in-process hosted read fixtures, with a closed child environment and denied sockets.
It checks the actual installed version, clean source identity, and artifact channel; finalization
also binds the captured artifact digest. The fixture receipt claims no production sign-in, write,
conflict/deletion/transfer, or live host acceptance. Temporary workspaces are removed on success or
failure; raw command output and paths are excluded from saved journey receipts. Runner, fixture,
preflight, bootstrap, and check-definition changes invalidate saved verification.
CI and the production verifier still run independently. State is ignored, private transport rather
than a second documentation authority; do not commit it. The conductor never merges, publishes,
changes host policy, installs host integrations, or deploys.

### One publication status and authored handoff

Use the conductor packet/status and PR checklist as the single operator publication gate. Its
`publication` result names the documented release, npm release, and update requirement captured
at preparation; these `captured*` fields remain historical after apply and are not current-stage
claims. Finalize/check return the bound verification result. Ordinary maintained pages link to
`releases/current` and `sources/current-release`. Keep one source review and migration guide for
pending-release scope, with the hold and remaining checks in the PR. Avoid appending a pending
publication disclaimer to every affected page; reconcile changed claims before finalization.
The immutable release evidence must reflect performed checks. Keep later verification in a
supporting Source or PR receipt instead of rewriting frozen evidence.

The lower-level `npm run docs:release -- --manifest <file>` remains available for a reviewed handoff.
It creates immutable versioned records and reconciles the stable release, archive, and publication
selection through Superbee. Release-sensitive integration tests derive selection counts and the
current version from fixture records, so adding a release does not require editing test numbers.

## Deployment

Portal builds the immutable public site artifact into `dist`. The public
`@superbee/portal-cloudflare/static-assets` adapter then verifies that complete artifact and
atomically assembles `deploy`: every inventoried byte plus only the host configuration Cloudflare
consumes and does not serve. The two directories stay separate because `dist` is inventory-exact.
Portal must be able to reject any extra or changed byte in it.

The package derives `_headers` from the artifact's declared response policy and exact media types.
It also derives every canonical 307 HTML alias from the artifact's hosting requirements. This
repository contributes only two site-specific rules: `/docs` and `/docs/` return 301 redirects to
the canonical root. Each names one exact path, so every other missing route still reaches the
published recovery body as a real 404. `scripts/deployment-assets.mjs` is the small consumer binding
for that policy. It does not duplicate Cloudflare limits, MIME tables, integrity checks, or
filesystem replacement logic.

`scripts/cloudflare-worker.mjs` is similarly small. It exports the package's verified public Portal
handler under a stable Wrangler entry path. Portal owns byte validation, route admission, recovery,
opaque downloads, View isolation and bridge behavior, and the live deployment-effect identity.
Wrangler keeps presentation routes asset-first so generated headers and canonical redirects apply,
then sends `/data/*`, `/bundle/*`, and the View bridge to the Worker for verified dynamic policy.

The MkDocs adapter independently materializes a conventional reference site under ignored
`.tmp/mkdocs/site` from the same owned projection; it is validated but not deployed by this
repository. Validate the exact artifact, Cloudflare assembly, and staged runtime locally:

```bash
npm run portal:build
npm run cloudflare:check
npm run cloudflare:reconciliation:check
```

After a deployment, compare the live origin against the exact artifact this repository built:

```bash
npm run verify:production -- --base https://docs.getsuperbee.com --dist dist
```

The command is a thin consumer of Portal's host-neutral verifier. Portal checks exact status, bytes,
media types, response headers, audience policy, fallback behavior, content negotiation, canonical
HTML routes, and their exact 307 aliases from the artifact's hosting requirements. This repository
adds only its page metadata, advertised Markdown-alternate, and two guessed `/docs` entry-route
assertions to the same receipt. No static-byte or canonical-redirect capability is waived.

Production activation belongs to `.github/workflows/verify-production.yml`, not to Cloudflare Git
builds or a bare Wrangler command. Its uncredentialed build job checks out the exact `main` commit,
expands repository history, runs the deterministic build and staging checks, and uploads only the
completed `dist` artifact. The reconciliation job downloads those exact bytes, assembles the
package-owned Cloudflare layer without rebuilding the site, and re-resolves `origin/main`
immediately before activation. A changed desired commit fails closed.

The preflight and reconciliation steps receive `CLOUDFLARE_API_TOKEN`. Before activation,
`npm run deployment:preflight` checks account-scoped custom-domain/Worker ownership, deployment
read access, and live robots bytes against the built artifact. It emits sanitized reason codes and
blocks activation on missing access, account/domain mismatch, incomplete API evidence, or robots
drift. This is a read-only probe and does not prove write permission. The workflow saves its receipt
even on failure. The reconciliation step runs the Cloudflare action from the pinned
`@superbee/portal` package. Before it receives credentials, the offline check supplies the target,
the expected live Ask service binding and the release inputs. A missing or unverifiable binding
blocks a successful release, including when the site bytes are unchanged.
The build checks the acquisition receipt
hash and validates the exported tree against that receipt. The workflow records Portal's Hosted
bundle revision, Git site commit and pinned tools in `release-inputs.json` with the receipts. The reconciler inspects provider generation, stages and digests the complete
activation unit, activates with strict generation protection, then externally verifies the live
effect. If a new activation fails verification and the prior generation was verified, the package
rolls back and verifies recovery. The workflow concurrency group never cancels an in-flight run, so
one production target has one serialized activation stream.

The workflow then runs the Docs-specific verifier over every expected status, byte digest, media
type, response header, redirect, fallback, and admitted View. An `if: always()` step uploads both
the reconciliation receipt and the Docs verification receipt for 30 days, including bounded
preflight failures and verified rollback outcomes. Its daily scheduled run uses probe mode and does
not mutate production, so deployment drift is detected against the current exact artifact. Hosted
edits that are synced but not yet published also make the scheduled probe fail; publish them by
dispatching the workflow on `main`. Only a publishing dispatch, including the redispatch after a push to
`main`, deploys. Retained exports expire after 30 days; if hosted edits stay unpublished
that long with no dispatch or merge, readers that need a published export fail until production
runs again.

Cloudflare's repository integration must remain disabled while this workflow is the production
writer. Enabling both would create two independent activation authorities. The
`npm run cloudflare:check` command remains a credential-free dry run, not deployment agreement, and
this repository intentionally exposes no `cloudflare:deploy` or `cloudflare:preview` script. `main`
is the production branch.

## Diagrams

Mermaid does not execute inside Superbee Markdown. Diagram source is compiled into a source-bound,
admitted static SVG whose exact committed bytes both documentation outputs consume:

```bash
npm run diagram:build   # apply source -> public bundle static SVG + v3 receipt
npm run diagram:check   # prove checked-in source/SVG/receipt agreement
npm run portal:preview  # inspect the exact Portal artifact locally
```

The exact `@superbee/docs-tooling` package owns both reusable compilation and the explicit,
namespace-bounded `superbee-docs diagram apply` publication conductor; this repository owns its
source, manifest, configuration, and receipt. Diagram source uses directive-free flowchart syntax
without font overrides and printable ASCII in v1. Browser layout geometry may
differ slightly across operating systems, so
checks re-render for safety and accessibility while source-bound projection metadata detects drift;
both output adapters separately pin the exact committed static SVG bytes. The old View HTML and
registrations remain byte-for-byte predecessor evidence; they are not maintained publication output.

If `diagram:build` reports an interrupted apply, run `npm run diagram:rollback` before retrying.
That repository command supplies the required root and config arguments. Apply never removes stale
publications merely because the local receipt no longer lists them; pruning is a separate,
explicitly authorized lifecycle operation.
