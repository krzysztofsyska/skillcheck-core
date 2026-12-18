import { randomBytes } from 'node:crypto';
import { candidateDocument } from '../../lib/competency-candidate-document.ts';
import { paidPackageScreensEnabled } from '../../lib/paid-package-screens.ts';

export const dynamic = 'force-dynamic';
export function GET(request:Request) {
  const nonce=randomBytes(18).toString('base64');
  const headers={'content-type':'text/html; charset=utf-8','cache-control':'private, no-store',
    'referrer-policy':'no-referrer','x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow',
    'content-security-policy':`default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`};
  // SC-016f: Preview/dev with COMPETENCY_CANDIDATE_PREVIEW (as before) or production with live sales on.
  // Environment only: the company is unknown before the token exchange; the broker and the database
  // check the grant (and the package when access was issued). The broker switch is still required.
  if(!paidPackageScreensEnabled('competency_test') ||
    process.env.COMPETENCY_BROKER_ENABLED!=='true'||new URL(request.url).search)
    return new Response('Zadanie niedostępne.',{status:404,headers});
  return new Response(candidateDocument(nonce),{headers});
}
