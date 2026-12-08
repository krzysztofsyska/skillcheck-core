# #649 — operator 2FA staged implementation

This foundation is not a running gate. Do not deploy or tell operators that 2FA is
required until the data and UI checks are wired and exercised together.

## Scope of the existing boundary

- Sales, billing, Fakturownia and AI costs use `salesOperator()`; the leads page
  has a separate role check. Pricing adds a separate owner check; preserve it.
- Recheck permissions in server actions using elevated adapters or connections,
  including cost controls and billing actions, before any adapter/provider call.
- Private `is_platform_operator` guards most database functions. Role grant/revoke
  lock and query the operator table directly; both need explicit enforcement too.
  Verify other function families and RLS policies against a current migration build.
- The Stripe webhook, candidate flows and service jobs keep their own boundaries.
  Never introduce operator session MFA as a requirement for machine identities.

## Safe activation

1. Keep the existing allowlist as the source of role membership. Provide an
   authenticated self-status path that can guide only active operators through
   enrolment, including at the first assurance level; it grants no business
   data and cannot grant roles. Apply the decision helper to the verified role
   and Supabase's current/next assurance levels, never a request parameter.
2. On production activation protect checks at both page/action and data layers.
   Database decision uses trusted session claims; role grant/revoke and data
   reads cannot succeed with only a password once the gate is active.
3. Do not enable on production until a synthetic operator has exercised setup,
   challenge, protected reads and mutations, refusal for wrong/missing method,
   and denial for a revoked role even with a valid second factor. Also confirm
   normal firm/client/candidate logins still work. Test failure and recovery
   with an authorised independent operator; don't add a self-service bypass.
4. Supabase changes, if needed, follow the controlled migration and review path.
   Keep the rollout inactive until existing operators can sign in with MFA and
   the owner approves the activation. Document trusted admin recovery and the
   rollback, require an independently verified operator, and never store a
   QR, TOTP secret or code in logs, review, evidence, or links.

Stage 1 added a fail-closed decision helper and unit tests without changing
UI, database, environment, sessions or access settings.

## Stage 2: application layer, not a release candidate

The next commit adds the TOTP screen, setup and challenge, plus the same server
guard for operator pages and mutations. Explicit `OPERATOR_MFA_PREVIEW=true`
allows local development or Vercel Preview only. Nothing writes that setting.
A standalone UI gate does not protect direct Data API callers: do not activate
outside an isolated fictional Preview acceptance exercise or merge this
partial PR. Incomplete TOTP setup and lost-device recovery require a tested
operator procedure before rollout. The pricing owner's separate check remains.

## Database handoff for independent review

- Keep `platform_operator_status()` as a role-only self check so an active
  operator can enroll. When the data gate is enabled, require both current
  role and the signed session's top-level `aal2` at the protected database
  boundary; missing or unfamiliar claims must not pass. Do not overload the
  enrollment status function with the data requirement.
- Preserve the existing grants and guard for customers and machine identities.
  Review the final catalog of migrations for all operator-only functions:
  inbox, pipeline, billing, AI costs, voice operations, and role grant/revoke.
  For grant/revoke keep their lock, last-operator rule and denial results;
  require a trusted second factor while checking the active caller under
  that lock. No browser-provided assurance values.
- Validate a migration on a fresh isolated database before promotion.
  Include role-only status, password-only blocked for all privileged operations,
  verified operator allowed, revoked operator blocked regardless of MFA,
  direct RPC checks, no grants widened, and ordinary client/candidate/webhook
  paths unchanged. Establish an authorized recovery procedure before assigning
  any production enforcement flag. No migration or database action in stage 2.
