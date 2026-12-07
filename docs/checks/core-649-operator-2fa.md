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

The current diff only adds a fail-closed decision helper and unit tests. No UI,
database, environment, session or access setting is changed.
