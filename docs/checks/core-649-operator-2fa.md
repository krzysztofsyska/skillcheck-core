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
A standalone UI gate does not protect direct Data API callers. Phase 3 prepares
the database guard but leaves it off. A real isolated fictional Preview
acceptance exercise and an independent review are still required. The pricing
owner's separate check remains.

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
  any production enforcement flag. No migration or database action took place in stage 2.

## Stage 3: staged database boundary, default off

- The forward migration `20261209095327_core_operator_mfa_database_gate.sql`
  only defines and wires the checks. It does not activate either application
  or database enforcement. The role-only `platform_operator_status()` reads
  active membership for the current operator, independent of MFA, and does
  not return business data.
- The six existing DB families continue to use their existing authorization:
  sales lead submission is unaffected; the operator reads, sales inbox,
  pipeline, billing, AI costs/budgets and voice operations use the existing
  shared gate. Billing/AI wrappers and trusted voice resolution entry points
  retain their previous permissions. Account grant/revoke also check
  assurance under the same advisory and membership row locks as before, and
  preserve the last-operator rule. Ordinary role and tenant checks remain.
- The operational DB gate requires a recognized, same-actor signed
  top-level `aal2` when enabled. Unsupported, missing or malformed assurance
  is not authority. There is no request setting, API key, app-visible row
  or metadata property that can activate, disable or satisfy the gate.
  The three private helpers check unchanged owner assumptions and remove any
  inherited default EXECUTE grants. No new table, candidate data or secret.
- This replaces existing authorization functions. It must not be handled by
  the automatic additive publisher; any production migration requires the
  reviewed exact-release procedure (path A). The bundled rollback restores
  original bodies and privileges; it is for isolated Preview or a separately
  approved correction, not a recovery shortcut on a live protected system.

### Acceptance and recovery before activation

1. On a disposable test DB the integration test turns on the gate by changing
   the private SQL function as DB owner, for test only. Test findings do not
   prove that Vercel Preview is configured, or that a live provider issued or
   challenged a TOTP factor.
2. Before any hosted exercise, prove the Vercel Preview and database are
   isolated to fictional data, app and DB point to the same test project, and
   the normal client/candidate/webhook routes do not need an operator session.
   In particular the restricted raw SQL voice resolution path needs proven
   trusted JWT assurance on its connection before activating MFA for it; do
   not pass a client-supplied value or give the server adapter an exemption.
   A test installation with the flag still off does not count as a DB gate
   acceptance test.
3. Confirm two authorized synthetic operators can finish enrollment and
   challenge with separate test devices, check direct and application data
   denial before challenge, approval after challenge, and denial immediately
   after role revocation. Check the existing pricing owner restriction too.
   Record only results; do not capture QR codes, secret strings, or codes.
4. For a simulated lost factor, use the other verified operator and the
   authorized Supabase Auth administrator procedure. Verify identity,
   remove access for any compromised sessions, suspend the matching operator
   role when there is another verified operator, reset only the affected
   factor, then re-enroll/challenge and restore the role explicitly. Recheck
   that the old session no longer authorizes an operator action. If there is
   no surviving verified operator, use the documented authorized account
   recovery escalation, not a self-service bypass or an MFA-off switch.
5. Production enforcement is intentionally unavailable in this PR. It needs
   tested production-target application support, an explicit reviewed
   activation migration with coordinated verification, a safe recovery path,
   and production approval. The migration staged here defaults off on every
   database. This PR must not be described as fully rolled out.

### TOTP device choice and unsupported methods

- Obtain assurance using the current session token and the provider's current
  factor list, not the cached user factor list in a browser session.
- At challenge, show one usable TOTP directly or require the operator to choose
  an app when several are verified. No default to the first of several. The
  action checks exactly one submitted factor ID against a fresh provider list.
  A missing, foreign, unverified or removed selection never starts a challenge.
- If the provider reports another verified method only (for example phone),
  display recovery instructions and no TOTP challenge or QR enrolment option.
  A verified factor reported during a stale enrolment also blocks new setup
  and verification of a pending replacement. Provider errors do not fall back
  to a lower assurance level; show only a generic retry message.
- The provider's existing fully verified session semantics remain unchanged.
  Preview acceptance still needs two synthetic verified operators, explicit
  factor/device choice, refusal after revocation, and assisted recovery. Do
  not add a fallback or allow sending setup QR or codes to anyone.
