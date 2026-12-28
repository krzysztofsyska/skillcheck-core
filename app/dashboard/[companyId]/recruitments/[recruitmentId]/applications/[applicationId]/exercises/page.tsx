import Link from 'next/link';
import {notFound} from 'next/navigation';
import {loadBehaviorContext,type BehaviorRoute} from '../../../../../../../../lib/behavior-context';
import {behaviorSchemaMissing} from '../../../../../../../../lib/behavior-assessment';
import {exerciseUuid} from '../../../../../../../../lib/exercise-context';
import {staffWorkSample} from '../../../../../../../../lib/competency-staff-response';
import {competencyReport,parseCompetencyAccess,competencyStates} from '../../../../../../../../lib/competency-staff';
import {competencyAccessRevocable} from '../../../../../../../../lib/competency-access';
import {closedProcessReason} from '../../../../../../../../lib/screening-closed';
import type {ExerciseDefinition} from '../../../../../../../../lib/exercise-definition';
import {CompetencyGrantForm,CompetencyReviewForm} from '../../../competency-forms';
import {loadCandidateIndividualQuestions} from '../../../../../../../../lib/individual-questions';
import {CandidateIndividualQuestions} from '../../../candidate-individual-questions';
import {competencyScreenAccess,competencyScreensMode} from '../../../../../../../../lib/candidate-report-competency';
import {polishDateTime} from '../../../../../../../../lib/polish-date-time';
// SC-014q (#823): brak funkcji w bazie i odmowa (brak zgłoszenia, uprawnień albo pakietu) nie miną po ponowieniu.
const lastingReadErrors=['PGRST202','42883','PT404','42501','PT402'];
const temporaryReadError=(error?:{code?:string}|null)=>!!error&&!lastingReadErrors.includes(error.code??'');
export default async function ExerciseChoices({params,searchParams}:{params:Promise<BehaviorRoute>;searchParams:Promise<{after?:string; attempt?:string}>}){
  const route=await params,{after,attempt}=await searchParams;
  const {client,candidate,canEdit,application,recruitment,position}=await loadBehaviorContext(route);
  // SC-016f: Preview/dev with COMPETENCY_CANDIDATE_PREVIEW (as before), or production with live sales on
  // AND a paid WERYFIKACJA / ASSESSMENT CENTER package (read only after the access check above).
  const mode = canEdit ? competencyScreensMode() : null;
  const screen = await competencyScreenAccess(mode, client, route.companyId);
  const staffPreview = canEdit && screen.allowed;
  const packageRefusal = screen.refusal;
  const base=`/dashboard/${route.companyId}/recruitments/${route.recruitmentId}/applications/${route.applicationId}`;
  // SC-014n (#812): nieudany odczyt oddanego testu to nie brak strony. PT404 z bazy (brak próby, brak dostępu,
  // wycofanie, nieoddana) to nadal „nie znaleziono”.
  const readFailed=()=><main className="workspace"><section><Link href={`${base}/assessments`}>← Etapy oceny</Link>
    <h1>Wykonanie zadań — {candidate.first_name} {candidate.last_name}</h1>
    <p role="alert">Nie udało się wczytać oddanego testu. <a href={`${base}/exercises?attempt=${attempt}`}>Spróbuj ponownie</a></p>
  </section></main>;
  if (attempt && !exerciseUuid.test(attempt)) notFound();
  // Nieudane sprawdzenie pakietu też jest nieudanym odczytem; brak pakietu i brak uprawnień — nie.
  if (attempt && screen.checkFailed) return readFailed();
  if (attempt && !staffPreview) notFound();
  // Both RPCs lock the same application. Keep separate requests sequential.
  const attempts=staffPreview?await client.rpc('list_competency_test_attempts',{target:route.applicationId}):null;
  const accessResult=staffPreview?await client.rpc('list_competency_test_access',{target:route.applicationId}):null;
  const access=accessResult&&!accessResult.error?parseCompetencyAccess(accessResult.data):null;
  // SC-014i: w zakończonym procesie baza odmawia wydania i rotacji (private.competency_eligible).
  const closedReason=staffPreview&&access&&!access.cancelled?closedProcessReason({application,recruitment,position}):null;
  const attemptsFailed=temporaryReadError(attempts?.error);
  // Widok ?attempt= zostaje bez zmian (SC-014n).
  const accessFailed=!attempt&&temporaryReadError(accessResult?.error);
  const retry=(text:string)=><p role="alert">{text} <a href={`${base}/exercises${after?`?after=${after}`:''}`}>Spróbuj ponownie</a></p>;
  const submitted = Array.isArray(attempts?.data) ? attempts.data.flatMap(row =>
    row && typeof row === 'object' && !Array.isArray(row) && row.state === 'submitted' &&
    typeof row.id === 'string' && exerciseUuid.test(row.id) && typeof row.version === 'number'
      ? [{id:row.id,version:row.version}] : []) : [];
  let answer = null;
  let report:ReturnType<typeof competencyReport>|null=null;
  let reportDefinition:ExerciseDefinition|null=null;
  let reportVersion:number|null=null;
  if (attempt) {
    if (attempts?.error && attempts.error.code !== 'PT404') return readFailed();
    if (!submitted.some(row => row.id === attempt)) notFound();
    const response = await client.rpc('read_competency_test_response',{target:attempt});
    if (response.error && response.error.code !== 'PT404') return readFailed();
    if (response.error) notFound();
    answer = staffWorkSample(response.data,route,attempt);
    if(!response.data||typeof response.data!=='object'||Array.isArray(response.data)||typeof response.data.definitionId!=='string')notFound();
    const exact=await client.from('exercise_definition_entries').select('id,version,definition').eq('company_id',route.companyId)
      .eq('recruitment_id',route.recruitmentId).eq('id',response.data.definitionId).maybeSingle();
    // 22P02 to błędne dane z odpowiedzi, nie chwilowa awaria: zostaje „nie znaleziono”.
    if(exact.error&&exact.error.code!=='22P02')return readFailed();
    if(exact.error||!exact.data)notFound();
    report=competencyReport(response.data,route,attempt,exact.data.id,exact.data.definition);reportDefinition=exact.data.definition;reportVersion=exact.data.version;
  }
  if(after&&!exerciseUuid.test(after))notFound();
  let query=client.from('exercise_definition_entries').select('*').eq('company_id',route.companyId).eq('recruitment_id',route.recruitmentId).order('id').limit(26);
  if(after)query=query.gt('id',after);
  const result=await query;
  if(result.error&&!behaviorSchemaMissing(result.error.code))throw new Error('Nie udało się wczytać zadań.');
  const rows=result.data?.slice(0,25)??[];
  // R1 / C6: tylko do odczytu, za flagą EXERCISE_AI_ENABLED i dla właściciela lub rekrutera.
  const individual=await loadCandidateIndividualQuestions(client,{...route,canEdit,flag:process.env.EXERCISE_AI_ENABLED});
  return <main className="workspace"><section><Link href={`${base}/assessments`}>← Etapy oceny</Link>
    <h1>Wykonanie zadań — {candidate.first_name} {candidate.last_name}</h1>
    {staffPreview && <section><h2>Oddane testy kompetencji</h2>
      {attemptsFailed ? retry(accessFailed ? 'Nie udało się wczytać oddanych testów ani dostępu do testu.' : 'Nie udało się wczytać oddanych testów.')
        : attempts?.error ? <p>Odczyt prób jest niedostępny.</p> : submitted.length === 0 ?
        <p>Brak oddanych testów.</p> : <ol>{submitted.map(row=><li key={row.id}>
          <Link href={base+'/exercises?attempt='+row.id}>Odpowiedź kandydata · wersja zadania {row.version}</Link>
        </li>)}</ol>}
      {answer !== null && report && reportDefinition && attempt && <>
        <h3>Raport z testu kompetencji</h3>
        <p>{reportDefinition.title} · wersja zadania {reportVersion}</p>
        <p>Ocena dotyczy tej wersji zadania i oddanej próbki pracy. Nie stanowi decyzji o zatrudnieniu.</p>
        <h4>Potwierdzone w próbce pracy</h4>
        {report.confirmed.length===0?<p>Brak ocenionych dowodów.</p>:report.confirmed.map(item=><article key={item.criterionIndex}>
          <strong>{item.competency}</strong><p>{item.rating==='above'?'Powyżej wymagań':item.rating==='meets'?'Zgodnie z wymaganiami':'Poniżej wymagań'}</p>
          <p>Uzasadnienie według rubryki: {item.rationale}</p>
          <blockquote>{item.evidence}</blockquote></article>)}
        <h4>Deklaracje kandydata — treść oddanej odpowiedzi</h4><p className="cv-text">{answer}</p>
        <h4>Braki danych</h4>{report.missing.length?<ul>{report.missing.map((name,i)=><li key={i}>{name}</li>)}</ul>:<p>Każde kryterium ma oceniony cytat.</p>}
        {report.review?<p>Wersja oceny: {report.review.version}. Pokrycie dowodami: {Math.round(report.review.coverage*100)}%.
          {report.review.score===null?' Za mało dowodów do wyniku zbiorczego.':` Wynik rubryki: ${report.review.score}/100; wymaga interpretacji człowieka.`}</p>:<p>Odpowiedź oczekuje na ocenę rekrutera.</p>}
        <CompetencyReviewForm key={attempt+':'+(report.review?.version??0)} route={route} attemptId={attempt} version={report.review?.version??0} definition={reportDefinition} previous={report.review?.criterionResults}/>
      </>}
    </section>}
    {packageRefusal && <p role="status">{packageRefusal}</p>}
    <p>Wybierz dokładną wersję zadania, które wykonano. Nowsza wersja kryteriów nie zmieni dawnych ocen. Brak danych nie oznacza niskiej oceny.</p>
    {accessFailed&&!attemptsFailed&&retry('Nie udało się wczytać dostępu do testu, więc nie można nim teraz zarządzać.')}
    {staffPreview&&accessResult?.error&&!accessFailed&&<p role="status">Zarządzanie dostępem jest niedostępne w tym środowisku.</p>}
    {staffPreview&&access?.cancelled&&<p role="status">Dostęp do testów został wycofany. Odpowiedzi i działania są niedostępne.</p>}
    {closedReason&&<p role="status">{`${closedReason} Nie można teraz wydać dostępu do testu ani zrotować linku.`}{access?.access.some(competencyAccessRevocable)&&' Możesz odwołać wcześniej wydany dostęp.'}</p>}
    {staffPreview&&access&&!access.cancelled&&!access.shortlisted&&!closedReason&&<p>Tej osoby nie ma na shortliście. Nowy link do testu możesz wydać dopiero po dodaniu jej do shortlisty.{access.access.some(competencyAccessRevocable)&&' Możesz odwołać wcześniej wydany dostęp.'} <Link href={`${base}/screening`}>Otwórz analizę i shortlistę tej osoby</Link></p>}
    {result.error?<p>Definicje zadań nie są jeszcze dostępne w tym środowisku.</p>:rows.length===0?<p>Brak wersji zadań na tej stronie.</p>:rows.map(row=><article key={row.id}>
      <h2>{row.definition.title} — wersja {row.version}</h2><p>{row.definition.kind==='competency_test'?'Test kompetencji':'Assessment Center'}</p>
      {staffPreview&&access&&row.definition.kind==='competency_test'&&<>
       {access.access.filter(g=>g.definitionId===row.id).map(g=><p key={g.grantId}>{competencyStates[g.state]} · rewizja dostępu {g.revision}
        {g.deadlineAt&&` · termin odpowiedzi ${polishDateTime(g.deadlineAt)}`}</p>)}
       {!access.cancelled&&<CompetencyGrantForm route={route} definitionId={row.id} grant={access.access.find(g=>g.definitionId===row.id)} canIssue={access.shortlisted&&!closedReason}/>}
      </>}
      <Link href={`${base}/exercises/${row.id}`}>Obserwacje i historia dla tej wersji</Link>
    </article>)}
    {individual&&<CandidateIndividualQuestions result={individual}/>}
    {(result.data?.length??0)>25&&<Link href={`${base}/exercises?after=${rows[24].id}`}>Następna strona</Link>}
  </section></main>;
}
