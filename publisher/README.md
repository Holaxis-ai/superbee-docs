# Docs publication on a bundle change

The private Cloudflare Worker wakes the existing `verify-production.yml` workflow on
`main`. Only that workflow can export, build, deploy, verify and update Ask. The daily
drift probe, manual dispatch and Git merge path keep working without the Worker.

## Hold a batch

Coordinate with other editors. Check `gh variable list -R Holaxis-ai/superbee-docs`.
Only an explicit `DOCS_AUTO_PUBLISH=true` enables automatic deployments. If enabled,
before the first write run

```sh
gh variable set DOCS_AUTO_PUBLISH -R Holaxis-ai/superbee-docs --body false
```

Let queued and running deployments finish first. Also hold merges and manual deployments.
A hold blocks new automatic exports for publication. It does not cancel an existing run,
prevent explicit publication or block an export-only rehearsal. The scheduled probe can
report drift while edits are in progress.

After the checks in [the project guide](../CLAUDE.md) and any required merge, restore
the variable to true only if you set the hold and the batch is ready. Check Actions for
a successful **Reconcile Docs revision** job covering the batch and a successful run.
The Worker retries with backoff. If needed, dispatch manually with the request ID blank.

## Operator setup

1. Deploy this directory's wrangler.jsonc in the same Cloudflare account as the sending
   service, initially with MODE off. No public URL, route or fetch handler is required.
   For a new stream, set VERIFIED_BASELINE to the last verified production revision.
   This initializes a new object once. Changing the setting never moves an existing cursor.
2. Use a private GitHub App installed only on this repository, with Actions write and
   implicit metadata read. Actions write is repository-wide. The Worker restricts dispatch
   to this workflow and ref. Do not share the key with a site, writer or Gateway.
   Configure GITHUB_APP_ID, GITHUB_INSTALLATION_ID, GITHUB_APP_KEY (PEM) and WORKLOAD_ID
   as Worker secrets via a secure input stream. Never commit their values.
3. Set MODE to prepare on deployment. Bind the sender to this Worker and its registered
   workload. Require a successful export-only run before enabling the repository
   variable and deploying with MODE set to publish. The checked-in default is off.
   Verify a new save and the revision in the successful reconciliation job.
4. To stop dispatch, deploy with MODE off or remove the sender binding. To stop new
   automatic deployments immediately, also set the repository variable false. Check
   in-flight jobs separately. Rotate or revoke the installation if access is in doubt.

## Recovery

The Portal release ticker coalesces changes for 90 seconds in a Durable Object per
workload. Docs supplies its own installation token and verifies the workflow's job
names. The storage adapter retains the single-bundle progress record, including any
pending request, so a rollback can resume it. Hosted rechecks access
and sends the current revision periodically, so a lost wake needs no manual replay.
A dispatch saves its random request ID first. After an uncertain response the Worker
looks for that ID in the 100 most recent main dispatches. Delivery is at least once.
A duplicate run still passes all existing reconciliation gates.

A failed, skipped or older result never acknowledges a newer revision. Retry starts
at five minutes and backs off to 160 minutes. Check the Worker logs and the workflow
run with the matching request ID if publication stalls. A manual dispatch can restore
service while the trigger is off. Publication requires the completed workflow and a
successful job naming the verified revision. An export-only run has a separate cursor.
