# Staging only: device enrollment for the canonical board

This directory is intentionally outside any automatic migration path. Do not run it on a live project. Use the clean, disposable PostgreSQL harness:

    psql -X -v ON_ERROR_STOP=1 "$DISPOSABLE_TEST_DATABASE_URL" -f staging/canonical-board-harness.psql

The adapter’s execution privilege is revoked for application roles by default. Do not enable the frontend flag until isolated database and end-to-end staging review have passed. No credentials are provisioned by installing the adapter.

Enrollment contract: `akunya_canonical_v2` with `p_action='pair'`, `p_code` containing the 32-character single-use hexadecimal invitation, and empty JSON object `p_args`. Successful response contains only `{ok:true,device:<64 lowercase hex characters>}`. The client must verify it with a subsequent v2 load before relying on it. The return is a bearer credential, not proof of the natural person at the browser.

Only an already-authorized private database operator can issue an invitation. Verify the recipient, existing Auth UUID, exact authorized project roles, and private trusted delivery path first. The private issuer checks the actual matching canonical project memberships, fixes the allowed project list, sets a short expiry, and stores only a digest. Do not place an invitation or device token in a URL, repository, public log, or analytics. No public admin minting or self-service bootstrap is provided. The current staging design does not use legacy v1 tokens or legacy pairing stores; existing browsers need a new, privately delivered invitation for v2.

Pairing locks the invitation and verifies matching project membership again, stores the new device digest bound to the actual user/role and granted project list, then consumes the invitation in the same transaction. On each subsequent request, authorization intersects the fixed device scope with current project memberships, so removing or changing a membership stops access even before device expiry. Removing a particular canonical device or unconsumed invitation row revokes it. There is no write access to private enrollment tables for app roles.

Synthetic tests verify credential-store separation, valid owner/IT enrollment, wrong-role and cross-project issuance denial, client role override denial, expired/revoked/reused invitations, scoped project reads, role drift after pairing, device revocation/expiry, and the existing synchronized workflow. The clean harness does not prove live PostgREST, browser or two-device deployment.
