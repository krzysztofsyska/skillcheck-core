import Link from 'next/link';
import {notFound} from 'next/navigation';
import {companyAccess} from '../../../../../../lib/company-access';
import {safeFailure,type RetentionRule} from '../../../../../../lib/erasure-preview';
import {RetentionWorkspace} from './forms';
export default async function RetentionPage({params}:{params:Promise<{companyId:string;candidateId:string}>}){
 const {companyId,candidateId}=await params;
 const {client,company,user}=await companyAccess(companyId);
 if(company.owner_id!==user.id)notFound();
 const candidate=await client.from('candidates').select('id,first_name,last_name').eq('company_id',companyId).eq('id',candidateId).maybeSingle();
 // SC-010c (#816): nieudany odczyt to nie brak strony (mogłoby wyglądać na usunięte dane) — „nie znaleziono” tylko dla 22P02 i pustej odpowiedzi.
 if(candidate.error&&candidate.error.code!=='22P02')return <main className="workspace"><section><Link href={`/dashboard/${companyId}/candidates/${candidateId}`}>← Kandydat</Link><h1>Retencja i podgląd usunięcia</h1><p role="alert">Nie udało się wczytać danych kandydata. <a href={`/dashboard/${companyId}/candidates/${candidateId}/retention`}>Spróbuj ponownie</a></p></section></main>;
 if(!candidate.data)notFound();
 const [policy,resolution]=await Promise.all([
  client.rpc('get_candidate_retention_policy',{target_company:companyId}),
  client.rpc('get_erasure_subject_resolution',{target_candidate:candidateId}),
 ]);
 const error=policy.error??resolution.error;
 const p=policy.data as {revision?:number;rules?:RetentionRule[]}|null;
 const r=resolution.data as {revision?:number;candidate_ids?:string[]}|null;
 return <main className="workspace"><section><Link href={`/dashboard/${companyId}/candidates/${candidateId}`}>← Kandydat</Link><h1>Retencja i podgląd usunięcia</h1><p>{candidate.data.first_name} {candidate.data.last_name}</p><p>Ten ekran pozwala ustalić zasady przechowywania i sprawdzić zakres danych. Zatwierdzenie żądania usunięcia wstrzymuje zmiany tych danych. Na tym ekranie nie uruchamia się wykonanie usunięcia.</p>{error?<p role="alert">{safeFailure(error.code)}</p>:<><RetentionWorkspace companyId={companyId} candidateId={candidateId} policyRevision={p?.revision??0} rules={p?.rules??[]} resolutionRevision={r?.revision??0} selectedIds={r?.candidate_ids??[]}/></>}</section></main>;
}
