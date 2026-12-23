import Link from "next/link";
import { notFound } from "next/navigation";
import { companyAccess } from "../../../../../lib/company-access";
import { applicationStatuses, withdrawalStage } from "../../../../../lib/application-withdrawal";
import { isUsableRecruitmentStatus } from "../../../../../lib/screening-closed";
import { recruitmentStatusLabel } from "../../../../../lib/recruitment-status";
import { AssignmentForm } from "../forms";
// SC-005m (issue #788): dopisek przy nazwie rekrutacji tylko dla wstrzymanej i zamkniętej; inne statusy i brak rekrutacji: nic.
const stoppedNote=(recruitment?:{status:string})=>recruitment&&(recruitment.status==='paused'||recruitment.status==='closed') ? ` (rekrutacja ${recruitmentStatusLabel(recruitment.status)?.toLowerCase()})` : '';
export default async function Candidate({params}: {params:Promise<{companyId:string;candidateId:string}>}) {
  const {companyId,candidateId}=await params;
  const {client,canEdit,company,user}=await companyAccess(companyId);
  const {data:candidate,error}=await client.from('candidates').select('*').eq('company_id',companyId).eq('id',candidateId).maybeSingle();
  if(error) throw new Error('Nie udało się wczytać kandydata.');
  if(!candidate) notFound();
  const [applications,recruitments]=await Promise.all([
    client.from('applications').select('*').eq('company_id',companyId).eq('candidate_id',candidateId),
    client.from('recruitments').select('id,name,status,position_id').eq('company_id',companyId).order('created_at',{ascending:false}),
  ]);
  if(applications.error||recruitments.error) throw new Error('Nie udało się wczytać rekrutacji.');
  // SC-005l (#780): bez odczytanego stanowiska rekrutacja nie jest proponowana; błąd odczytu ukrywa tylko formularz.
  const usable=recruitments.data.filter(r=>isUsableRecruitmentStatus(r.status));
  // Tylko stanowiska tych rekrutacji, partiami: limit wierszy API nie może po cichu ukryć aktywnego stanowiska.
  const positionIds=canEdit ? Array.from(new Set(usable.map(r=>r.position_id))) : [];
  const positions=await Promise.all(Array.from({length:Math.ceil(positionIds.length/100)},(_,i)=>
    client.from('positions').select('id,status').eq('company_id',companyId).in('id',positionIds.slice(i*100,(i+1)*100))));
  const positionStatus=new Map(positions.flatMap(batch=>batch.data??[]).map(p=>[p.id,p.status]));
  const offered=usable.filter(r=>positionStatus.has(r.position_id)&&positionStatus.get(r.position_id)!=='archived');
  const stopped=recruitments.data.some(r=>r.status==='paused'||r.status==='closed');
  const archived=usable.some(r=>positionStatus.get(r.position_id)==='archived');
  const hidden=[stopped&&'wstrzymane lub zamknięte',archived&&'na zarchiwizowane stanowiska'].filter(Boolean).join(' oraz ');
  return <main className="workspace"><section><Link href={`/dashboard/${companyId}/candidates`}>← Kandydaci</Link><h1>{candidate.first_name} {candidate.last_name}</h1><p>{candidate.email || 'Brak adresu e-mail'}</p><p>{candidate.phone || 'Brak telefonu'}</p>
    <p><Link href={`/dashboard/${companyId}/candidates/${candidateId}/cv`}>CV i anonimizacja tekstu</Link></p>{company.owner_id===user.id && <p><Link href={`/dashboard/${companyId}/candidates/${candidateId}/retention`}>Retencja i podgląd usunięcia</Link></p>}<h2>Rekrutacje kandydata</h2>{applications.data.length ? <ul>{applications.data.map(a=><li key={a.id}><Link href={`/dashboard/${companyId}/recruitments/${a.recruitment_id}`}>{recruitments.data.find(r=>r.id===a.recruitment_id)?.name ?? 'Rekrutacja'}</Link>{stoppedNote(recruitments.data.find(r=>r.id===a.recruitment_id))} — {applicationStatuses[a.status]} · <Link href={`/dashboard/${companyId}/recruitments/${a.recruitment_id}/applications/${a.id}/report`}>Raport kandydata</Link>{canEdit && withdrawalStage(a.status)==='open' && <> · <Link href={`/dashboard/${companyId}/candidates/${candidateId}/withdrawal/${a.id}`}>Kandydat się wycofał</Link></>}</li>)}</ul> : <p>Kandydat nie jest jeszcze przypisany do rekrutacji.</p>}
    {canEdit && recruitments.data.length>0 && (positions.some(batch=>batch.error) ? <p role="alert">Nie udało się wczytać stanowisk, więc nie można teraz przypisać kandydata. Odśwież stronę.</p> : offered.length ? <>{hidden && <p>Rekrutacje {hidden} nie są tu proponowane, bo nie da się w nich prowadzić zgłoszeń.</p>}<AssignmentForm companyId={companyId} candidateId={candidateId} recruitments={offered}/></> : <p>Nie ma otwartej rekrutacji, do której można przypisać kandydata, bo rekrutacje {hidden || 'wstrzymane lub zamknięte'} nie pozwalają prowadzić zgłoszeń.</p>)}
  </section></main>;
}
