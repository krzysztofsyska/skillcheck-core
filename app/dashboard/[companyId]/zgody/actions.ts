'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { accessForSave } from '../../../../lib/action-access';
import { companyAccess } from '../../../../lib/company-access';
import { MARKETING_CONSENT_VERSION, type MarketingConsentNotice } from '../../../../lib/marketing-consent';
import { writeRejected } from '../../../../lib/write-result';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// SC-019t (#1070): the same refusal codes as app/operator/billing/actions.ts; any other error leaves the result unknown.
const refused = (error: { code?: string }) => writeRejected(error) || /^(PT4\d\d|40001|40P01|PGRST202)$/.test(error.code ?? '');

/** SC-CONSENT-001: the company's own one-click grant and withdrawal. Only the
 * owner may change it (the database re-checks), and both paths APPEND to the
 * ledger — a withdrawal never deletes or overwrites the grant, so the history
 * and the time of withdrawal are preserved. Nothing is sent to anyone here. */
async function change(form: FormData, op: 'grant' | 'withdraw') {
  const companyId = String(form.get('companyId') ?? '');
  if (!uuidPattern.test(companyId)) redirect('/dashboard');
  const back = (status: MarketingConsentNotice): never => {
    revalidatePath(`/dashboard/${companyId}/zgody`);
    redirect(`/dashboard/${companyId}/zgody?status=${status}`);
  };
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return back('access_retry');
  const { client, company, user } = access;
  if (user.id !== company.owner_id) back('failed');
  const { error } = await Promise.resolve(op === 'grant'
    // No source argument: this RPC always records 'company_panel', which is
    // where the click happened. The provenance is not something a caller may
    // name — see public.marketing_consent_grant in the migration.
    ? client.rpc('marketing_consent_grant', {
      target_company: companyId, consent_version: MARKETING_CONSENT_VERSION,
    })
    : client.rpc('marketing_consent_withdraw', { target_company: companyId }))
    .catch(() => ({ error: { code: '', message: '' } }));
  // marketing_consent_not_active: nothing to withdraw; the state already matches.
  if (error?.message?.includes('marketing_consent_not_active')) back('unchanged');
  if (error) back(refused(error) ? 'failed' : `${op}_unknown`);
  back(op === 'grant' ? 'granted' : 'withdrawn');
}

export async function grantMarketingConsent(form: FormData) { await change(form, 'grant'); }
export async function withdrawMarketingConsent(form: FormData) { await change(form, 'withdraw'); }
