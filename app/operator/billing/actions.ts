'use server';

import { revalidatePath } from 'next/cache';
import { notFound, redirect } from 'next/navigation';
import { createClient } from '../../../lib/supabase/server';
import { isTemporaryAuthError } from '../../../lib/auth-read-error';
import { parseGrantForm, parsePolicyForm, parseReleaseForm, parseTrialForm, sc19OperatorError, type Sc19OperatorNotice, type Sc19OperatorWrite } from '../../../lib/sc19-operator';
import { writeRejected } from '../../../lib/write-result';

const done = (status: Sc19OperatorNotice | null, search = '', unknown?: Sc19OperatorWrite): never => {
  revalidatePath('/operator/billing');
  const query = new URLSearchParams(status ? { status } : {});
  if (search) query.set('q', search);
  if (unknown) query.set('unknown', unknown);
  redirect(`/operator/billing?${query}`);
};

// SC-019q (#1061): the same refusal codes as app/operator/sales/actions.ts; any other error leaves the result unknown.
const refused = (error: { code?: string }) => writeRejected(error) || /^(PT4\d\d|40001|40P01|PGRST202)$/.test(error.code ?? '');

// The form says that the result of an earlier attempt at the same operation is unknown.
const earlier = (form: FormData, write: Sc19OperatorWrite) => form.get('unknown') === write ? write : undefined;

// Every RPC re-checks the current operator allowlist, including revocation.
async function rpc(name: 'sc19_operator_set_package_policy' | 'sc19_operator_approve_trial'
  | 'sc19_operator_grant_paid' | 'sc19_operator_set_auto_free' | 'sc19_operator_release_trial_nip'
  | 'sc19_operator_publish_offer',
  args: Record<string, string | number | boolean>, success: Sc19OperatorNotice, search: string,
  write: Sc19OperatorWrite, unknown?: Sc19OperatorWrite) {
  const client = await createClient();
  const { data: { user }, error: authError } = await client.auth.getUser();
  // The login service did not answer: nothing was sent to the database, so say so instead of asking for a new login.
  if (!user && isTemporaryAuthError(authError)) done('auth_retry', search, unknown);
  if (authError || !user) redirect('/login');
  const { error } = await Promise.resolve(client.rpc(name, args as never)).catch(() => ({ error: { code: '', message: '' } }));
  if (!error) done(success, search);
  if (error!.code === '42501') notFound();
  const notice = sc19OperatorError(error!);
  if (notice === 'failed' && !refused(error!)) done(null, search, write);
  done(notice, search, unknown);
}

const searchOf = (form: FormData) => {
  const value = form.get('q');
  return typeof value === 'string' ? value.trim().slice(0, 200) : '';
};

export async function savePolicy(form: FormData) {
  const unknown = earlier(form, 'policy');
  const input = parsePolicyForm(form);
  if (!input) done('invalid', '', unknown);
  if (form.get('confirm') !== 'yes') done('confirm', '', unknown);
  await rpc('sc19_operator_set_package_policy', input!, 'policy_saved', '', 'policy', unknown);
}

export async function approveTrial(form: FormData) {
  const unknown = earlier(form, 'trial');
  const search = searchOf(form);
  const input = parseTrialForm(form);
  if (!input) done('invalid', search, unknown);
  if (form.get('confirm') !== 'yes') done('confirm', search, unknown);
  await rpc('sc19_operator_approve_trial', input!, 'trial_approved', search, 'trial', unknown);
}

/** SC-FREE-AUTO-001: the operator switch for automatic FREE. The database holds
 * the authoritative value (default off) and re-checks the operator role. */
export async function setAutoFree(form: FormData) {
  const unknown = earlier(form, 'auto_free');
  const value = form.get('enabled');
  if (value !== 'true' && value !== 'false') done('invalid', '', unknown);
  if (form.get('confirm') !== 'yes') done('confirm', '', unknown);
  await rpc('sc19_operator_set_auto_free', { enabled: value === 'true' }, 'auto_free_saved', '', 'auto_free', unknown);
}

/** Frees a trial NIP that an account occupied without representing the company,
 * so the real company can activate FREE. The database re-checks the operator
 * role, demands a reason and records who released what, when and why. It changes
 * no balance: taking analyses back is a billing action and the owner's decision. */
export async function releaseTrialNip(form: FormData) {
  const unknown = earlier(form, 'nip_release');
  const search = searchOf(form);
  const input = parseReleaseForm(form);
  if (!input) done('invalid', search, unknown);
  if (form.get('confirm') !== 'yes') done('confirm', search, unknown);
  await rpc('sc19_operator_release_trial_nip', input!, 'nip_released', search, 'nip_release', unknown);
}

/** SC-019 offer publication: makes the approved PRESELEKCJA package, its price
 * and its terms visible on the checkout page of a verified company. The offer
 * itself — price, number of CV analyses and the whole contract text — is a
 * reviewed constant in the database function, so there is nothing to parse here:
 * the operator decides whether to publish, never what. The database re-checks
 * the operator role, the price catalog and the granted quota, and refuses rather
 * than publish an offer that disagrees with either. */
export async function publishOffer(form: FormData) {
  if (form.get('confirm') !== 'yes') done('confirm');
  await rpc('sc19_operator_publish_offer', {}, 'offer_published', '', 'offer');
}

export async function grantPaid(form: FormData) {
  const unknown = earlier(form, 'grant');
  const search = searchOf(form);
  const input = parseGrantForm(form);
  if (!input) done('invalid', search, unknown);
  if (form.get('confirm') !== 'yes') done('confirm', search, unknown);
  await rpc('sc19_operator_grant_paid', input!, 'paid_granted', search, 'grant', unknown);
}
