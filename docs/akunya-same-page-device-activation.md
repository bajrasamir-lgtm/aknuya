# Same-page device activation, staging only

No existing passwordless owner browser is required to create the *first*
invitation, but an already-authorized backend administrator is required.
Do not mark the UI connected based on the invitation being consumed.
This client change is disabled unless both the canonical test configuration and
`NEXT_PUBLIC_AKUNYA_ENROLLMENT_STAGING=1` are present on a preview/development
build. Live configuration and production access are not changed.

## Trusted admin and staged server contract

- Privately create an invitation bound to the target's existing real auth user
  and a role they currently have in the canonical project membership table.
  Do not look up a subject based only on anonymous user-provided email and do
  not provision a role as a side effect of consuming the invitation. Record
  intended scopes, issue/expiry times, and trusted issuer for audit; show no
  identity or project information to an unconnected browser.
- Reuse the existing high-entropy token generator, hex formats and server-side
  digest representation. Store only invitation and device digests, not raw
  codes. Use a short validity window, one consumption, no unsafe retry loop,
  a generic denial, and rate limits for the network edge. Consumption, scope
  recheck and canonical device binding must commit atomically under a row lock.
  No direct anonymous table grants.
- `akunya_canonical_v2` receives `{p_action:"pair",p_code:<32 hex>,p_args:{}}`
  in the HTTP body only. An authorized success responds with
  `{ok:true,device:<64 hex>}` once. All later requests use the device credential
  with `load` / scoped detail and mutation checks. Revalidate live membership
  and device expiry/revocation every time. If a response is lost after commit,
  an administrator may revoke the resulting device and issue one fresh
  invitation; never reveal the already issued raw credential from the DB.
- A canonical-only invitation/device must not grant legacy all-board access.
  Do not insert pending canonical invitations in the old public v1 invitation
  path without a legacy entry-point guard. Either extend the current pairing
  path with trusted canonical-only scope, or store canonical-only credential
  reservations separately while reusing the checked token-generation and digest
  primitives. Verify old v1 cannot consume the invite or load privileged legacy
  data with the new token. This client patch cannot enforce server isolation.

## Same page behavior

- If an invitation is ever approved for delivery, the existing board address
  carries it after the `#akunya_invite=` fragment, not as a query parameter, path,
  cookie, or ordinary message transcript. A fragment stays out of the document
  HTTP URL. The root entry removes the recognized fragment via history
  replacement before mounting the canonical board; a wrong query placement is
  rejected and scrubbed from history. The browser explicitly sends no referrer
  on the HTTPS RPC. Do not run third-party analytics that capture fragments,
  and never log credentials, HTTP bodies or links.
- A valid invite reveals one inline “Gerät verbinden” button on an unconnected
  or expressly denied device; it is not a login form and does not open a
  new portal. Do not consume on preview, hidden frame or link scanner. Once
  explicitly used, remove the raw invite from client state whether it succeeds
  or fails. Do not silently replace an already active device or fall back to
  a separate board.
- Verify canonical `load` succeeds with the new token before persisting the
  credential on that origin. If authorization, expiry, storage or any handshake
  fails, show no real data or action controls. Preserve older local exports
  and drafts; do not migrate them automatically.

Run `node tests/akunya-invitation.mjs` on Node 24 for the local synthetic
transport/handshake smoke check. A two-device end-to-end test still needs an
authorized isolated backend, test identities and test device grants. Cover
race/replay, expired, revoked, wrong role, no scope, v1 rejection, and
lost response before any live approval.
