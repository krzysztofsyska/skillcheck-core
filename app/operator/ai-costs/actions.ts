'use server';

import { revalidatePath } from 'next/cache';
import { notFound, redirect } from 'next/navigation';
import { createClient } from '../../../lib/supabase/server';
import { isTemporaryAuthError } from '../../../lib/auth-read-error';
import { writeRejected } from '../../../lib/write-result.ts';
import { aiCostError, isUuid, parseFxForm, parseOtherCostForm, type AiCostNotice } from '../../../lib/ai-cost-dashboard';

const back = (form: FormData) => {
  const value = form.get('back');
  // Only the panel's own query string, never an arbitrary redirect target.
  return typeof value === 'string' && /^[a-zA-Z0-9=&_-]{0,200}$/.test(value) ? value : '';
};

type Attempt = { query: string; form: string; key: string; earlier: boolean };
// SC-021c (#1053): after an unknown result the address carries the form (`pending`) and its request key (`retry`), so
// the retry sends the same key and the database returns the existing entry instead of adding the cost twice.
const attempt = (form: FormData, name: string): Attempt => ({
  query: back(form), form: name, key: String(form.get('requestKey') ?? ''), earlier: form.get('earlier') === 'yes',
});

const done = (status: AiCostNotice, { query, form, key, earlier }: Attempt): never => {
  revalidatePath('/operator/ai-costs');
  const params = new URLSearchParams(query);
  params.set('status', status);
  if (status === 'unknown' || (earlier && status !== 'fx_saved' && status !== 'cost_saved')) {
    params.set('pending', form);
    // A conflict means the key is already used or the line already corrected: the next entry needs a new key.
    if (status !== 'conflict' && isUuid(key)) params.set('retry', key);
  }
  redirect(`/operator/ai-costs?${params}`);
};

// Also a refusal: PT4xx, a rolled back transaction and a function missing from the API, as in SC-005ar.
const refused = (error: { code?: string }) => writeRejected(error) || /^(PT4\d\d|40001|40P01|PGRST202)$/.test(error.code ?? '');

// Each RPC re-checks the current operator allowlist (including revocation) and every value.
async function rpc(name: 'sc021_operator_add_fx_rate' | 'sc021_operator_add_other_cost', args: Record<string, unknown>,
  success: AiCostNotice, from: Attempt) {
  const client = await createClient();
  const { data: { user }, error: authError } = await client.auth.getUser();
  // The login service did not answer: nothing was sent to the database, so say so instead of asking for a new login.
  if (!user && isTemporaryAuthError(authError)) done('auth_retry', from);
  if (authError || !user) redirect('/login');
  const { error } = await client.rpc(name, args as never);
  if (error?.code === '42501') notFound();
  done(!error ? success : refused(error) ? aiCostError(error) : 'unknown', from);
}

export async function addFxRate(form: FormData) {
  const from = attempt(form, 'fx');
  const input = parseFxForm(form);
  if (!input) done('invalid', from);
  if (form.get('confirm') !== 'yes') done('confirm', from);
  await rpc('sc021_operator_add_fx_rate', input!, 'fx_saved', from);
}

export async function addOtherCost(form: FormData) {
  const supersedes = form.get('supersedes');
  const from = attempt(form, isUuid(supersedes) ? supersedes : 'cost');
  const input = parseOtherCostForm(form);
  if (!input) done('invalid', from);
  if (form.get('confirm') !== 'yes') done('confirm', from);
  await rpc('sc021_operator_add_other_cost', input!, 'cost_saved', from);
}
