import Link from "next/link";
import { notFound } from "next/navigation";
import { companyAccess } from "../../../../../lib/company-access";
import { StageForm, StageControls } from "./assessment-forms";
import { RecruitmentNameForm, RecruitmentStatusForm } from "./recruitment-forms";
import { PreselectionGroups, type GroupRow } from "./bulk/groups";
import { loadCurrentRanking, withClosedNotice, withGroupCurrency } from "../../../../../lib/preselection-currency";
import { assessmentCenterPreviewEnabled } from "../../../../../lib/assessment-center-preview";
import { applicationStatuses, withdrawalStage } from "../../../../../lib/application-withdrawal";
import { recruitmentStatusLabel } from "../../../../../lib/recruitment-status";
import { isUsableRecruitmentStatus } from "../../../../../lib/screening-closed";
import { loadShortlistTestStates } from "../../../../../lib/shortlist-test-states";
import type { Application, Candidate } from "../../../../../lib/supabase/database.types";
type Client=Awaited<ReturnType<typeof companyAccess>>["client"];
// SC-005p (#794): wszystkie zgłoszenia rekrutacji w kolejności id, każde ze swoim kandydatem. API może uciąć porcję
// bez błędu, więc koniec zgłoszeń to dopiero pusta porcja, a o nieodczytanych kandydatów pytamy ponownie.
async function recruitmentCandidates(client:Client,companyId:string,recruitmentId:string) {
  const applications:Pick<Application,'id'|'candidate_id'|'status'>[]=[];
  for(let after='';;) {
    let query=client.from('applications').select('id,candidate_id,status').eq('company_id',companyId).eq('recruitment_id',recruitmentId);
    if(after) query=query.gt('id',after);
    const {data,error}=await query.order('id').limit(500);
    if(error) throw new Error('Nie udało się wczytać zgłoszeń.');
    if(!data.length) break;
    applications.push(...data);
    after=data[data.length-1].id;
  }
  const people=new Map<string,Pick<Candidate,'id'|'first_name'|'last_name'>>();
  // Porcje po 50 id: krótki adres zapytania, jak w raporcie preselekcji.
  for(let offset=0;offset<applications.length;offset+=50) {
    let missing=applications.slice(offset,offset+50).map(a=>a.candidate_id);
    while(missing.length) {
      const {data,error}=await client.from('candidates').select('id,first_name,last_name').eq('company_id',companyId).in('id',missing);
      // Pusta odpowiedź: kandydata nie da się odczytać. To błąd, a nie krótsza lista.
      if(error||!data.length) throw new Error('Nie udało się wczytać kandydatów.');
      for(const c of data) people.set(c.id,c);
      missing=missing.filter(id=>!people.has(id));
    }
  }
  return applications.map(application=>({application,person:people.get(application.candidate_id)!}));
}
// SC-008e (#1082): zgłoszenia, które są teraz na shortliście. Usunięcie zostawia wpis z datą, a ponowne dodanie tworzy
// nowy, więc liczy się tylko wpis bez removed_at (w bazie najwyżej jeden na zgłoszenie). Porcje jak wyżej: koniec to
// dopiero pusta porcja. null = nie wszystko dało się odczytać; to nie jest pusta ani krótsza shortlista.
async function shortlistedApplications(client:Client,companyId:string,recruitmentId:string) {
  const listed=new Set<string>();
  for(let after='';;) {
    let query=client.from('recruitment_shortlist_entries').select('application_id').eq('company_id',companyId).eq('recruitment_id',recruitmentId).is('removed_at',null);
    if(after) query=query.gt('application_id',after);
    const {data,error}=await query.order('application_id').limit(500);
    if(error||!Array.isArray(data)) return null;
    if(!data.length) return listed;
    for(const row of data) listed.add(row.application_id);
    after=data[data.length-1].application_id;
  }
}
export default async function Recruitment({params}: {params:Promise<{companyId:string;recruitmentId:string}>}) {
  const {companyId,recruitmentId}=await params;
  const {client,canEdit}=await companyAccess(companyId);
  const {data:recruitment,error}=await client.from('recruitments').select('*').eq('company_id',companyId).eq('id',recruitmentId).maybeSingle();
  if(error) throw new Error('Nie udało się wczytać rekrutacji.');
  if(!recruitment) notFound();
  const candidates=await recruitmentCandidates(client,companyId,recruitmentId);
  const listed=await shortlistedApplications(client,companyId,recruitmentId);
  const onList=listed&&candidates.filter(({application})=>listed.has(application.id));
  // Wpis bez zgłoszenia z listy kandydatów (np. dodany w trakcie wczytywania) też znaczy, że shortlista jest niepełna.
  const shortlist=onList&&onList.length===listed.size?onList:null;
  const finished=shortlist?.filter(({application})=>withdrawalStage(application.status)!=='open').length;
  // SC-014ag (#1090): stan testu kompetencji osób z shortlisty; gdy firma nie używa testów, lista o nich nie wspomina.
  const tests=await loadShortlistTestStates(client,{companyId,recruitmentId,canEdit,applicationIds:shortlist?.map(({application})=>application.id)??[]});
  const stages = await client.from('assessment_stages').select('*').eq('company_id',companyId).eq('recruitment_id',recruitmentId).order('sequence');
  if(stages.error) throw new Error('Nie udało się wczytać etapów.');
  const groups = await client.rpc('get_preselection_groups',{target_recruitment:recruitmentId});
  // SC-005s (#807): funkcja dla braku grup zwraca '[]', więc błąd albo null to nieudany odczyt, a nie pusta lista.
  const groupsFailed = !!groups.error || groups.data === null;
  // Same currency rule as the report: a group is current only for the analysis the ranking uses now.
  // If the ranking cannot be read, every group is shown as outdated (fail closed).
  // Every ranking page is read; any failed page marks every group outdated (fail closed).
  const rankingById = groupsFailed ? null : await loadCurrentRanking(client, recruitmentId);
  // Reuse the batch/report currency rule: PostgreSQL UUIDs are case-insensitive,
  // while the ranking map uses normalized keys. A missing link still means stale.
  const groupRows: GroupRow[] = (await withClosedNotice(client, companyId, recruitment, withGroupCurrency(
    groupsFailed ? [] : groups.data as (Omit<GroupRow,'stale'|'unreviewed'> & {analysis_id?:unknown})[],
    rankingById,
  ))).map(({group_current: _current, group_state, ...row})=>({...row, stale: group_state === 'stale', unreviewed: group_state === 'unreviewed'}));
  // SC-005k (#776): status rekrutacji; nieznany status nie dostaje etykiety, zdania ani linku wgrywania CV.
  const statusLabel = recruitmentStatusLabel(recruitment.status);
  // SC-005l (#780): zarchiwizowane albo nieodczytane stanowisko też nie dostaje linku wgrywania CV.
  const usable = isUsableRecruitmentStatus(recruitment.status);
  const position = usable ? await client.from('positions').select('status').eq('company_id',companyId).eq('id',recruitment.position_id).maybeSingle() : null;
  const positionStatus = position?.error ? undefined : position?.data?.status;
  const uploadCv = canEdit && usable && !!positionStatus && positionStatus !== 'archived';
  const closedForCv = recruitment.status === 'paused' || recruitment.status === 'closed';
  // SC-005az (#1088): formularze dostają tylko te pola, nie cały wiersz.
  const {id,company_id,name,status,updated_at}=recruitment;
  const editable={id,company_id,name,status,updated_at};
  return <main className="workspace"><section><Link href={`/dashboard/${companyId}`}>← Panel firmy</Link><h1>{recruitment.name}</h1>{statusLabel && <p>Status rekrutacji: <strong>{statusLabel}</strong></p>}{canEdit && <><RecruitmentNameForm recruitment={editable}/><RecruitmentStatusForm recruitment={editable}/></>}<p><Link href={`/dashboard/${companyId}/positions/${recruitment.position_id}`}>Profil stanowiska</Link> · <Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}/interview-guide`}>Przewodnik rozmowy</Link></p><p><Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}/exercises`}>Zadania kompetencyjne i Assessment Center</Link></p>{canEdit&&assessmentCenterPreviewEnabled()&&<p><Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}/assessment-center`}>Sesja Assessment Center</Link></p>}
    <p><Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}/diagnostyka`}>Mało CV? Diagnostyka rekrutacji i wskaźniki czasu</Link></p>
    {process.env.SC19_PACKAGES_ENABLED === 'true' && <p className="lead"><Link href={`/dashboard/${companyId}/billing?recruitmentId=${encodeURIComponent(recruitmentId)}`}>Pakiet i pozostałe analizy CV</Link> · <Link href={`/dashboard/${companyId}/billing/checkout?recruitmentId=${encodeURIComponent(recruitmentId)}`}>Kup kolejną PRESELEKCJĘ</Link></p>}{closedForCv && <p role="status">Rekrutacja jest wstrzymana lub zamknięta — nie można dodawać CV.</p>}{positionStatus === 'archived' && <p role="status">Stanowisko jest zarchiwizowane — nie można dodawać CV.</p>}{canEdit && usable && !positionStatus && <p role="status">Nie udało się wczytać stanowiska, więc nie można teraz dodawać CV. Odśwież stronę.</p>}<p>{uploadCv && <><Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}/bulk`}><strong>Wgraj wiele CV</strong></Link>{' — '}</>}<Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}/bulk`}>paczki CV i postęp przetwarzania</Link></p>
    <h2 id="shortlista">Shortlista{shortlist && ` (${shortlist.length})`}</h2>
    {!shortlist ? <p role="alert">Nie udało się wczytać shortlisty — odśwież stronę.</p> : !shortlist.length ? <p>Nikogo nie ma teraz na shortliście.{canEdit && ' Osobę dodasz na ekranie „Preselekcja AI” przy jej nazwisku, po zatwierdzeniu analizy CV.'}</p> : <>
      <ul>{shortlist.map(({application:a,person:c})=><li key={a.id}><Link href={`/dashboard/${companyId}/candidates/${c.id}`}>{c.first_name} {c.last_name}</Link> — {applicationStatuses[a.status]} · <Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}/applications/${a.id}/screening`}>Analiza CV i shortlista</Link> · <Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}/applications/${a.id}/exercises`}>Zadania</Link>{tests.kind==='ready' && ` · Test kompetencji: ${tests.labels.get(a.id)}`}</li>)}</ul>
      {tests.kind==='ready' && <p>Gdy osoba ma kilka testów, lista pokazuje jeden stan, najpierw ten, który czeka na ocenę. Wszystkie testy zobaczysz w „Zadania”.</p>}
      {tests.kind==='failed' && <p role="alert">{tests.message}</p>}
      {tests.kind==='unavailable' && <p role="status">{tests.message}</p>}
      {!!finished && <p>Zgłoszenia zakończone lub wycofane na tej liście: {finished}. Tym osobom nie można już wydać dostępu do testu.</p>}
    </>}
    <h2 id="preselekcja">Wyniki preselekcji (grupy)</h2>
    {groupsFailed ? <p role="alert">Nie udało się wczytać wyników preselekcji — odśwież stronę.</p> : <PreselectionGroups companyId={companyId} recruitmentId={recruitmentId} rows={groupRows} canEdit={canEdit}/>}
    <h2 id="candidates">Kandydaci w rekrutacji</h2>
    {candidates.length ? <ul>{candidates.map(({application:a,person:c})=><li key={a.id}><Link href={`/dashboard/${companyId}/candidates/${c.id}`}>{c.first_name} {c.last_name}</Link> — {applicationStatuses[a.status]} · <Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}/applications/${a.id}/screening`}>Preselekcja AI</Link> · <Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}/applications/${a.id}/interview`}>Pytania na rozmowę</Link> · <Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}/applications/${a.id}/assessments`}>Etapy oceny</Link> · <Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}/applications/${a.id}/report`}>Raport kandydata</Link></li>)}</ul> : <p>Brak przypisanych kandydatów.</p>}
    <p><Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}/report`}>Raport preselekcji i eksport</Link></p>
    <Link href={`/dashboard/${companyId}/candidates`}>Otwórz bazę kandydatów i przypisz osobę do rekrutacji</Link>
    <h2>Plan etapów oceny</h2>
    <p>Nazwanie etapu „AI” nie uruchamia żadnej integracji. Opisz, co rekruter ma sprawdzić i jakie dowody zebrać.</p>
    {!stages.data.length && <p>Brak zdefiniowanych etapów.</p>}
    <ul>{stages.data.map((stage,index)=><li key={stage.id}><strong>{stage.sequence}. {stage.name}</strong>{stage.description && <p className="cv-text">{stage.description}</p>}{canEdit && <StageControls companyId={companyId} recruitmentId={recruitmentId} stageId={stage.id} name={stage.name} first={index === 0} last={index === stages.data.length - 1}/>}</li>)}</ul>
    {canEdit && <details><summary>Dodaj etap oceny</summary><StageForm companyId={companyId} recruitmentId={recruitmentId} nextSequence={(stages.data.at(-1)?.sequence ?? 0)+1}/></details>}
  </section></main>;
}
