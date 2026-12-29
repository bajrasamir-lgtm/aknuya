# Akunya canonical board: staging contract

This is an inactive adapter for the existing Akunya page, not another board,
login page, deployment, or source of task data. The rollout switch is false.
No code calls an endpoint until the server contract and the cutover are ready.

## Server requirements before wiring

1. Resolve the existing passwordless credential on the trusted server against
   a valid, unexpired, explicitly scoped device grant. Do not put a device
   credential in a URL, browser log, example, or analytics event. Never let the
   client supply its own role or project membership. Recheck on every request.
   If the grant is missing, revoked, expired, or unbound to a canonical
   identity/scope, deny it; do not give anonymous direct table access.
2. Read the existing canonical tasks and task events already used by the
   signed-in portal. Return scoped projects and task summaries with stable task
   UUID + display task number, authorized role/actions, version and comment
   count. The listing response has no comment bodies, credentials, images, or
   owner-only metadata. Read exact-task details, comment bodies and attachments
   only through separately authorized task-UUID requests. Give comments stable
   IDs from the canonical event store; a total count is not an unread count.
3. Check the allowed status transition and expected version again for each
   mutation on the server. For return, require the comment. Make review with
   an optional comment and ownership acceptance each atomic. Retries with the
   same mutation ID may return the original result; a committed mutation must
   not generate duplicate events. Do not claim a write succeeded until a
   confirmed server response.
4. Do not dial back existing RLS or grant anonymous direct reads. Rate-limit
   connection/credential actions and scope access to the projects actually
   authorized for that device. If a scoped, privileged server function is
   necessary, explicitly check grants, role, task/project and expiration before
   data access, lock down function permissions, and verify no public bypass.
5. Adopt canonical priority and order as part of the same cutover rather than
   leave writes aimed at the old snapshot. For an unavailable authorized view,
   show an explicit connection state and keep write actions unavailable. Never
   silently show the local preview as a supposedly shared result. Existing
   local backups stay intact; no automatic migration or overwrite of them.

## Staging acceptance

- Without a valid device grant, no canonical task, count, body, visual or write
  is returned. Test an expired/revoked device and a device scoped to the wrong
  project on both listing and exact-task routes.
- On two authorized staging browsers, the same task number must resolve to the
  same UUID. IT starts and submits with a comment, the owner sees the count and
  exact comment on refresh, and owner acceptance shows “Fertiggestellt” in both
  browsers. IT cannot accept; filters and order do not change task identity.
- Test owner return with reason, IT resubmission, stale-version conflict and
  ambiguous retries. Test scope and revocation immediately after pairing.
- Confirm that opening the current link neither changes the route nor writes
  local data into shared storage. Stage the cutover first; this contract does
  not authorize a live deployment or change the production database.
