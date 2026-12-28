import Link from "next/link";
import { notFound } from "next/navigation";
import { companyAccess } from "../../../../../lib/company-access";
import { applicationStatuses, withdrawalStage } from "../../../../../lib/application-withdrawal";
import { isUsableRecruitmentStatus } from "../../../../../lib/screening-closed";
import { recruitmentStatusLabel } from "../../../../../lib/recruitment-status";
import type { Application, Position, Recruitment } from "../../../../../lib/supabase/database.types";
import { AssignmentForm, CandidateDetailsForm } from "../forms";
type Client=Awaited<ReturnType<typeof companyAccess>>["client"];
const readError='Nie udało się wczytać rekrutacji.';
// SC-005m (issue #788): dopisek przy nazwie rekrutacji tylko dla wstrzymanej i zamkniętej; inne statusy i brak rekrutacji: nic.
const stoppedNote=(recruitment?:{status:string})=>recruitment&&(recruitment.status==='paused'||recruitment.status==='closed') ? ` (rekrutacja ${recruitmentStatusLabel(recruitment.status)?.toLowerCase()})` : '';
// SC-005q (#798): API może uciąć porcję bez błędu, więc koniec listy to dopiero pusta porcja, a błąd porcji to błąd strony.
async function candidateApplications(client:Client,companyId:string,candidateId:string) {
  const rows:Application[]=[];
  for(let after='';;) {
    let query=client.from('applications').select('*').eq('company_id',companyId).eq('candidate_id',candidateId);
    if(after) query=query.gt('id',after);
    const {data,error}=await query.order('id').limit(500);
    if(error) throw new Error(readError);
    if(!data.length) return rows;
    rows.push(...data);
    after=data[data.length-1].id;
  }
}
// Od najnowszej, przy równej dacie po id. Rekrutacja dodana w trakcie odczytu przesuwa porcje, więc powtórzony wiersz liczy się raz.
async function companyRecruitments(client:Client,companyId:string) {
  const rows=new Map<string,Pick<Recruitment,'id'|'name'|'status'|'position_id'>>();
  for(let offset=0;;) {
    const {data,error}=await client.from('recruitments').select('id,name,status,position_id').eq('company_id',companyId)
      .order('created_at',{ascending:false}).order('id').range(offset,offset+499);
    if(error) throw new Error(readError);
    if(!data.length) return rows;
    for(const r of data) if(!rows.has(r.id)) rows.set(r.id,r);
    offset+=data.length;
  }
}
// O stanowiska, których zabrakło w odpowiedzi, pytamy ponownie; pusta odpowiedź: reszty nie widać. null: błąd odczytu.
async function readPositions(client:Client,companyId:string,ids:string[]) {
  const rows:Pick<Position,'id'|'status'>[]=[];
  for(let missing=ids;missing.length;) {
    const {data,error}=await client.from('positions').select('id,status').eq('company_id',companyId).in('id',missing);
    if(error) return null;
    if(!data.length) break;
    rows.push(...data);
    const read=new Set(data.map(p=>p.id));
    missing=missing.filter(id=>!read.has(id));
  }
  return rows;
}
export default async function Candidate({params}: {params:Promise<{companyId:string;candidateId:string}>}) {
  const {companyId,candidateId}=await params;
  const {client,canEdit,company,user}=await companyAccess(companyId);
  const {data:candidate,error}=await client.from('candidates').select('*').eq('company_id',companyId).eq('id',candidateId).maybeSingle();
  if(error) throw new Error('Nie udało się wczytać kandydata.');
  if(!candidate) notFound();
  const [applications,recruitmentById]=await Promise.all([
    candidateApplications(client,companyId,candidateId),
    companyRecruitments(client,companyId),
  ]);
  const recruitments=Array.from(recruitmentById.values());
  // SC-005l (#780): bez odczytanego stanowiska rekrutacja nie jest proponowana; błąd odczytu ukrywa tylko formularz.
  const usable=recruitments.filter(r=>isUsableRecruitmentStatus(r.status));
  // Tylko stanowiska tych rekrutacji, partiami: limit wierszy API nie może po cichu ukryć aktywnego stanowiska.
  const positionIds=canEdit ? Array.from(new Set(usable.map(r=>r.position_id))) : [];
  const positions=await Promise.all(Array.from({length:Math.ceil(positionIds.length/100)},(_,i)=>
    readPositions(client,companyId,positionIds.slice(i*100,(i+1)*100))));
  const positionStatus=new Map(positions.flatMap(batch=>batch??[]).map(p=>[p.id,p.status]));
  const offered=usable.filter(r=>positionStatus.has(r.position_id)&&positionStatus.get(r.position_id)!=='archived');
  const stopped=recruitments.some(r=>r.status==='paused'||r.status==='closed');
  const archived=usable.some(r=>positionStatus.get(r.position_id)==='archived');
  const hidden=[stopped&&'wstrzymane lub zamknięte',archived&&'na zarchiwizowane stanowiska'].filter(Boolean).join(' oraz ');
  return <main className="workspace"><section><Link href={`/dashboard/${companyId}/candidates`}>← Kandydaci</Link><h1>{candidate.first_name} {candidate.last_name}</h1><p>{candidate.email || 'Brak adresu e-mail'}</p><p>{candidate.phone || 'Brak telefonu'}</p>
    {canEdit && <CandidateDetailsForm candidate={{id:candidate.id,company_id:companyId,first_name:candidate.first_name,last_name:candidate.last_name,email:candidate.email,phone:candidate.phone,updated_at:candidate.updated_at}}/>}
    <p><Link href={`/dashboard/${companyId}/candidates/${candidateId}/cv`}>CV i anonimizacja tekstu</Link></p>{company.owner_id===user.id && <p><Link href={`/dashboard/${companyId}/candidates/${candidateId}/retention`}>Retencja i podgląd usunięcia</Link></p>}<h2>Rekrutacje kandydata</h2>{applications.length ? <ul>{applications.map(a=><li key={a.id}><Link href={`/dashboard/${companyId}/recruitments/${a.recruitment_id}`}>{recruitmentById.get(a.recruitment_id)?.name ?? 'Rekrutacja'}</Link>{stoppedNote(recruitmentById.get(a.recruitment_id))} — {applicationStatuses[a.status]} · <Link href={`/dashboard/${companyId}/recruitments/${a.recruitment_id}/applications/${a.id}/report`}>Raport kandydata</Link>{canEdit && withdrawalStage(a.status)==='open' && <> · <Link href={`/dashboard/${companyId}/candidates/${candidateId}/withdrawal/${a.id}`}>Kandydat się wycofał</Link></>}</li>)}</ul> : <p>Kandydat nie jest jeszcze przypisany do rekrutacji.</p>}
    {canEdit && recruitments.length>0 && (positions.some(batch=>!batch) ? <p role="alert">Nie udało się wczytać stanowisk, więc nie można teraz przypisać kandydata. Odśwież stronę.</p> : offered.length ? <>{hidden && <p>Rekrutacje {hidden} nie są tu proponowane, bo nie da się w nich prowadzić zgłoszeń.</p>}<AssignmentForm companyId={companyId} candidateId={candidateId} recruitments={offered}/></> : <p>Nie ma otwartej rekrutacji, do której można przypisać kandydata, bo rekrutacje {hidden || 'wstrzymane lub zamknięte'} nie pozwalają prowadzić zgłoszeń.</p>)}
  </section></main>;
}
