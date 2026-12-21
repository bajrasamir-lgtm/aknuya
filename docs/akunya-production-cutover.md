# Akunya same-link production cutover review

This branch is review-only. Nothing here activates live traffic, issues
invitations, changes permissions, copies task data, or changes the address.

## Build settings and boundaries

The production entry is exactly `https://aknuya.vercel.app/` (normal URL query
and fragment rules apply). Other hosts, preview aliases, insecure origins,
unexpected canonical service endpoints, and private credential types are not
eligible. The mode additionally requires Vercel's own
`NEXT_PUBLIC_VERCEL_ENV=production`; do not override the framework variable.

| Vercel target | Setting | Purpose |
| --- | --- | --- |
| Production only | `NEXT_PUBLIC_AKUNYA_CANONICAL_PRODUCTION_MODE` | Unset or `off`: unchanged prelaunch behavior. `paused`: no data requests or write controls, no fallback. `active`: canonical only on the permitted origin. |
| Production only | `NEXT_PUBLIC_AKUNYA_CANONICAL_PRODUCTION_SUPABASE_URL` | Exact existing canonical production service origin. The gate rejects additional paths, other projects, alternate origins, and missing values. |
| Production only | `NEXT_PUBLIC_AKUNYA_CANONICAL_PRODUCTION_SUPABASE_KEY` | Publishable key only, supplied through Vercel configuration and verified by the correct Supabase gateway. Never use admin/service-role, JWT, invite, device credentials, or secrets in a public variable. |
| Production only | `NEXT_PUBLIC_AKUNYA_ENROLLMENT_PRODUCTION` | Keep unset until explicitly approving real enrollment. `1` enables the inline one-time activation only when canonical production mode already passes all gates. |
| Isolated QA preview branch only | `NEXT_PUBLIC_AKUNYA_CANONICAL_STAGING`, `NEXT_PUBLIC_AKUNYA_ENROLLMENT_STAGING`, and the existing `…_STAGING_SUPABASE_URL` / `…_STAGING_SUPABASE_KEY` | Same protected QA with synthetic identities and its isolated expected project; never re-use for production. |

These settings are build-time and require a new deployment. The canonical
active, paused, and invalid routes never mount the legacy board or use
`?team=1` to bypass the gate. Anonymous canonical browsers have no task,
comment, image, count or write API without a scoped device grant. This does not
delete historically published preview builds or their standalone static assets.

Production uses a separate browser credential slot for v2. An old v1
credential is not accepted by this production entry as a starting enrollment.
Preview may read the pre-provisioned legacy credential only within its QA
origin. No raw identity material is logged or included in source; original
browser backups are untouched and not automatically merged.

## Operator steps before any live activation

1. Confirm authorization and canonical project membership of the actual owner
   and named IT identity independently. Do not auto-register user identities,
   widen scope, or configure general anonymous table access. Only an authorized
   production administrator may apply the reviewed canonical DB upgrade and
   grant the scoped RPC. Neither the UI merge nor a green preview approves this.
2. Re-run the two-device test on the isolated QA project: IT starts and submits
   a fake comment, owner sees the exact badge/detail and accepts, both see
   “Fertiggestellt” after reload. Test stale version, wrong project, revoked
   device, expired or replayed invitation, pause, and query-fragment handling.
3. Confirm existing canonical task counts/source, private backups, and old
   editor state without importing local data. Retain previous approved
   deployment references and the separate database shutdown procedure. Start
   with a paused canonical build to verify exact routing and fail-closed view
   before enabling writes and enrollments.
4. After authorized activation, a clean anonymous browser must see no real
   tasks and no write control. Only after closed approvals, provision the
   confirmed owner and IT separately; one-time credential transport is private.
   Verify the first authorized sessions on the same address without duplicating
   or writing fake tasks in production.

## Rollback without diverging task stores

- To stop issuing/consuming *new* invites at the frontend, disable the separate
  enrollment flag in a new authorized deployment. Existing scoped devices are
  not switched to a different store. For immediate cancellation of outstanding
  enrollments, the authorized database operator must revoke those invites.
- To pause the app, deploy production mode `paused`. It renders a notice and
  mounts neither board; anonymous and enrolled browser sessions send no
  canonical traffic from that build. Never switch to `off` after migration
  merely to make the legacy UI writable again. Do not remove or overwrite
  canonical data, membership, review notes, or original browser backups.
- Older open sessions can still have write code until refresh. If an immediate
  all-device halt is required and specifically authorized, pause/revoke the
  canonical RPC at the database boundary, verify denial and that the latest
  canonical task/comment remains intact, then deploy the paused UI. Do not
  auto-grant a second writer. Only resume after examining the cause, verifying
  scope and restoring the reviewed RPC access.

## Local synthetic checks

`node tests/akunya-canonical-production.mjs`,
`node tests/akunya-canonical-same-link.mjs` and
`node tests/akunya-invitation.mjs` (Node 24). The production-policy tests use
placeholder publishable-shaped values and perform no live DB requests.
