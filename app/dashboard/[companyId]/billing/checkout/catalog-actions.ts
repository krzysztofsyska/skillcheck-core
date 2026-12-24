'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { accessForSave } from '../../../../../lib/action-access';
import { companyAccess } from '../../../../../lib/company-access';
import { catalogQuotes, catalogRpc, catalogUuid } from '../../../../../lib/sc19-catalog-orders';

// SC-019h: the errors sc19_create_catalog_order (and the functions it calls) raises when the offer is no longer the one
// shown. commerce_invalid belongs here because this action already checked consent, the request key and the quote, so
// what is left is that no catalog is published.
const changedOffer = ['22023 commerce_stale_quote', '22023 commerce_unavailable', '22023 commerce_package_required',
 '22023 commerce_incompatible', '22023 commerce_invalid', '55000 commerce_disabled'];
// Other refusals the functions raise on purpose: nothing was saved. Any other error (timeout, network, gateway)
// does not say whether the write went through, so it is 'unknown'.
const refusedWrite = ['22023', '25001', '42501'];
type WriteError = { code: string; message: string } | null;
function orderStatus(error: WriteError) {
 if (!error) return 'created';
 if (error.code === '23505') return 'pending';
 if (changedOffer.includes(`${error.code} ${error.message}`)) return 'changed';
 if (error.code === '42501') return 'refused';
 return refusedWrite.includes(error.code) ? 'failed' : 'unknown';
}

export async function placeCatalogOrder(form: FormData) {
 const companyId = form.get('companyId');
 if (!catalogUuid(companyId)) redirect('/dashboard');
 const access = await accessForSave(companyAccess(companyId));
 const recruitment = form.get('recruitmentId');
 const base = `/dashboard/${companyId}/billing/checkout`;
 const query = new URLSearchParams();
 if (catalogUuid(recruitment)) query.set('recruitmentId', recruitment);
 if (!access) { query.set('catalogStatus', 'retry'); redirect(`${base}?${query}`); }
 const { client, company, user } = access;
 let status = 'failed';
 if (company.owner_id === user.id && process.env.SC19_PACKAGES_ENABLED === 'true' &&
  process.env.SC19_CATALOG_ORDERS_ENABLED === 'true' && form.get('accepted') === 'yes') {
  try {
   const raw = form.get('quote');
   if (typeof raw !== 'string' || raw.length > 24000) throw Error('Invalid quote');
   const quote = catalogQuotes([JSON.parse(raw)])[0];
   const request = form.get('requestId');
   if (!catalogUuid(request)) throw Error('Invalid request');
   status = 'unknown';
   const { error } = await catalogRpc(client, 'sc19_create_catalog_order', {
    target_company: companyId, request_key: request, expected_quote: quote, accepted: true,
   });
   status = orderStatus(error);
  } catch { /* 'failed' before the write, 'unknown' once it was sent */ }
 }
 query.set('catalogStatus',status);
 revalidatePath(base); redirect(`${base}?${query}`);
}

export async function cancelCatalogOrder(form: FormData) {
 const companyId=form.get('companyId'), orderId=form.get('orderId');
 if (!catalogUuid(companyId) || !catalogUuid(orderId)) redirect('/dashboard');
 const access=await accessForSave(companyAccess(companyId));
 const query=new URLSearchParams({catalogStatus:'retry'});
 const recruitment=form.get('recruitmentId');if(catalogUuid(recruitment))query.set('recruitmentId',recruitment);
 const base=`/dashboard/${companyId}/billing/checkout`;
 if (!access) redirect(`${base}?${query}`);
 const { client, company, user }=access;
 if (company.owner_id!==user.id) redirect('/dashboard');
 let status='unknown';
 try {
  const { error }=await catalogRpc(client,'sc19_cancel_catalog_order',{target_company:companyId,target_order:orderId});
  status=!error?'cancelled':refusedWrite.includes(error.code)?'failed':'unknown';
 } catch { /* the write may have gone through */ }
 query.set('catalogStatus',status);revalidatePath(base);redirect(`${base}?${query}`);
}
