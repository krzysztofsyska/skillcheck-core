import Link from 'next/link';
import { notFound } from 'next/navigation';
import { exerciseContext } from '../../../../../../lib/exercise-context';
import { polishDateTime } from '../../../../../../lib/polish-date-time';
import { assessmentCenterPreviewEnabled, assessmentCenterScreensMode } from '../../../../../../lib/assessment-center-preview';
import { paidPackageRefusal, resolvePaidPackageScreen } from '../../../../../../lib/paid-package-screens';
import { AC_PACKAGE_MISSING_TEXT, loadAcPackageState } from '../../../../../../lib/assessment-center-package';
import { parseExerciseDefinition } from '../../../../../../lib/exercise-definition';
import { closedProcessReason } from '../../../../../../lib/screening-closed';
import {
  AC_FINALIST_LIMIT, AC_NO_DATA, AC_RECOMMENDED_FINALISTS, AC_STAGE_LIMIT, acChangeAssessments, acStageTypes,
  buildAssessmentCenterSessionReport,
} from '../../../../../../lib/assessment-center-session';
import {
  AC_NO_GAPS, AC_TEXT_WITHHELD, acAgreementText, acEvidenceGapText, acChangeLabel as changeLabel, acRatingLabel as ratingLabel, acSessionStatusLabel as statusLabel,
  acAssessorLabels, loadAcAssessorNames, loadAcFinalistLabels, loadAcTeam, readAcSession, rowsByIds,
} from '../../../../../../lib/assessment-center-session-export';
import {
  addAcSessionFinalist, addAcSessionStage, assignAcSessionPair, confirmAcReconciliation, createAcSession, createAcSessionFromTemplate,
  recordAcReconciliation, recordAcSessionEntry, removeAcSessionFinalist, removeLastAcSessionStage, setAcSessionStatus,
} from './actions';
import { AcSessionForm } from './forms';

// SC-AC-SESSION (#276). Preview-only page behind AC_PAIRED_SHEETS_PREVIEW. It shows
// evidence for a human decision: no total, no ranking, no hire/reject suggestion.
export const dynamic = 'force-dynamic';
// R3 SC-016m (O1): after closing, the database refuses every write; the page says so instead of a form.
const AC_SESSION_CLOSED_TEXT = 'Sesja jest zamknięta — zapis nie jest możliwy.';
// SC-016y (#761): the reason for a closed process is said before this sentence (see closedReason).
const SESSION_NOT_EDITABLE_TEXT = 'W tej sesji nie można teraz niczego zapisać ani zmienić.';
// SC-016z (#762): the database refuses every write for a finalist whose own application is finished
// (private.ac_lock_application). Only the application is asked about here, so the process is a neutral open one.
const FINALIST_FINISHED_TEXT = 'Zgłoszenie tej osoby jest zakończone lub wycofane.';
const applicationFinished = (application: Parameters<typeof closedProcessReason>[0]['application']) =>
  closedProcessReason({ application, recruitment: { status: 'open' }, position: { status: 'active' } }) !== null;
const stageTypeLabel = (value: string) => acStageTypes.find(([key]) => key === value)?.[1] ?? value;
const when = (value: string) => <time dateTime={value}>{polishDateTime(value)}</time>;

type Client = Awaited<ReturnType<typeof exerciseContext>>['client'];
// SC-016ae (#799): every current exercise of the recruitment, in the order of the view (exercise_id). The API may cut
// a page without an error, so only an empty page is the end. After a failed read the rows read so far are kept.
async function sessionExercises(client: Client, companyId: string, recruitmentId: string) {
  const rows: { id: string; version: number; definition: unknown }[] = [];
  for (let after = ''; ;) {
    let query = client.from('latest_exercise_definitions').select('id,exercise_id,version,definition').eq('company_id', companyId)
      .eq('recruitment_id', recruitmentId);
    if (after) query = query.gt('exercise_id', after);
    const { data, error } = await query.order('exercise_id').limit(100);
    if (error || !data) return { rows, failed: true };
    if (!data.length) return { rows, failed: false };
    rows.push(...data);
    after = data[data.length - 1].exercise_id;
  }
}

// SC-016af (#804): every application on the active shortlist, in the order of application_id (unique there). As above,
// only an empty page is the end. null = some page could not be read, so nobody is called „nie jest już na shortliście”.
async function sessionShortlist(client: Client, companyId: string, recruitmentId: string) {
  const listed: string[] = [];
  for (let after = ''; ;) {
    let query = client.from('recruitment_shortlist_entries').select('application_id').eq('company_id', companyId)
      .eq('recruitment_id', recruitmentId).is('removed_at', null);
    if (after) query = query.gt('application_id', after);
    const { data, error } = await query.order('application_id').limit(100);
    if (error || !Array.isArray(data)) return null;
    if (!data.length) return listed;
    listed.push(...data.map(row => row.application_id));
    after = data[data.length - 1].application_id;
  }
}
// SC-016af: statuses in small batches; `complete: false` = some status is unknown, the ones read so far are kept.
const sessionStatuses = (client: Client, companyId: string, recruitmentId: string, applicationIds: string[]) =>
  rowsByIds(applicationIds, ids => client.from('applications').select('id,status').eq('company_id', companyId)
    .eq('recruitment_id', recruitmentId).in('id', ids));

export default async function AssessmentCenterSessionPage({ params }: { params: Promise<{ companyId: string; recruitmentId: string }> }) {
  if (!assessmentCenterPreviewEnabled()) notFound();
  const route = await params;
  const { client, company, user, canEdit, editable, recruitment, position } = await exerciseContext(route.companyId, route.recruitmentId);
  if (!canEdit) notFound();
  const { companyId, recruitmentId } = route;
  const recruitmentPath = `/dashboard/${companyId}/recruitments/${recruitmentId}`;
  const isOwner = company.owner_id === user.id;
  // SC-016y (#761): no candidate is involved here, so the application status is a neutral 'new'; finalists are checked separately.
  const closedReason = editable ? null : closedProcessReason({ application: { status: 'new' }, recruitment, position });
  const frame = (body: React.ReactNode) => <main className="workspace"><section>
    <Link href={recruitmentPath}>← Rekrutacja</Link>
    <h1>Sesja Assessment Center — {recruitment.name}</h1>
    <p>Strona pokazuje dowody z obserwacji. Nie wylicza wyniku, nie tworzy rankingu i nie podejmuje decyzji o zatrudnieniu — decyzję podejmuje człowiek.</p>
    {body}
  </section></main>;
  // SC-016f: on production (live sales on) the paid ASSESSMENT CENTER package is required,
  // read only after the company access check above. The database still refuses with PT402.
  const screen = await resolvePaidPackageScreen(assessmentCenterScreensMode(), () => loadAcPackageState(client, companyId));
  if (!screen.allowed) return frame(<p role="status">{paidPackageRefusal(screen.state, AC_PACKAGE_MISSING_TEXT)}</p>);

  const read = await readAcSession(client, recruitmentId);
  if (read.state === 'unavailable') return frame(<p role="status">Sesje Assessment Center nie są jeszcze dostępne w tym środowisku.</p>);
  if (read.state === 'none') {
    // SC-016y: a closed process refuses any session, so the reason is said for both roles.
    if (closedReason) return frame(<p role="status">{`Dla tej rekrutacji nie zaplanowano jeszcze sesji. ${closedReason} Nie można teraz zaplanować sesji.`}</p>);
    if (!isOwner || !editable) return frame(<p>Dla tej rekrutacji nie zaplanowano jeszcze sesji. Sesję planuje właściciel firmy.</p>);
    // ROADMAP R3: without the paid package the database refuses the session; say it instead of a form.
    if (await loadAcPackageState(client, companyId) === 'missing') return frame(<p role="status">{AC_PACKAGE_MISSING_TEXT}</p>);
    return frame(<>
      <h2>Zaplanuj sesję</h2>
      <p>Jedna sesja na rekrutację. Zalecane {AC_RECOMMENDED_FINALISTS[0]}–{AC_RECOMMENDED_FINALISTS[1]} finalistów, najwyżej {AC_FINALIST_LIMIT}.</p>
      <AcSessionForm action={createAcSession.bind(null, route)} legend="Nowa sesja" button="Utwórz sesję" saved="Utworzono sesję.">
        <label>Nazwa sesji<input name="title" maxLength={200} required /></label>
        <label>Kompetencje do oceny — jedna w wierszu, nazwy dokładnie jak w kryteriach ćwiczeń
          <textarea name="competencies" rows={5} required /></label>
      </AcSessionForm>
      <AcSessionForm action={createAcSessionFromTemplate.bind(null, route)} legend="Szablon: case HRBP (dane syntetyczne)"
        button="Utwórz sesję z szablonu HRBP" saved="Utworzono sesję z szablonu.">
        <p>Trzy etapy studium przypadku (diagnoza przyczyn, konsekwencje finansowe, plan zmiany) i symulacja rozmowy z człowiekiem. Firma i liczby w szablonie są zmyślone.</p>
      </AcSessionForm>
    </>);
  }

  if (read.state === 'error') return frame(<p role="alert">Nie udało się wczytać sesji. <a href={`${recruitmentPath}/assessment-center`}>Spróbuj ponownie</a></p>);
  if (read.state === 'invalid') return frame(<p role="alert">Nie udało się zweryfikować danych sesji. Raport nie jest wyświetlany.</p>);
  const { session } = read;
  const report = buildAssessmentCenterSessionReport(session);
  const { status } = session.session;

  const finalistIds = new Set(session.finalists.map(finalist => finalist.applicationId));
  // SC-016ad (#795): the shortlist is read first, so names are read only for the people this screen shows.
  // SC-016u: null = the shortlist could not be read; that is never shown as „nie jest już na shortliście”.
  const listed = status !== 'closed' ? await sessionShortlist(client, companyId, recruitmentId) : null;
  const canAddFinalist = isOwner && editable && status !== 'closed' && session.finalists.length < AC_FINALIST_LIMIT;
  const notInSession = canAddFinalist ? (listed ?? []).filter(id => !finalistIds.has(id)) : [];
  const canAddStage = isOwner && editable && status === 'draft' && session.stages.length < AC_STAGE_LIMIT;
  const [labels, exercises, team, assessorNames, packageState, applicationStatuses] = await Promise.all([
    loadAcFinalistLabels(client, companyId, recruitmentId, [...Array.from(finalistIds), ...notInSession]),
    canAddStage ? sessionExercises(client, companyId, recruitmentId) : null,
    loadAcTeam(client, companyId),
    loadAcAssessorNames(client, companyId, recruitmentId),
    isOwner && status === 'draft' ? loadAcPackageState(client, companyId) : null,
    status !== 'closed' ? sessionStatuses(client, companyId, recruitmentId, Array.from(finalistIds)) : null,
  ]);
  // ROADMAP R3: asesor jako „Ty”, nazwa z bazy (R3-AC-NAMES, gdy wolno ją zobaczyć), „Właściciel firmy”
  // albo „Członek zespołu N” — nigdy identyfikator konta.
  const who = acAssessorLabels(user.id, company.owner_id, team, assessorNames);
  if (!labels) return frame(<p role="alert">Nie udało się wczytać zgłoszeń.</p>);
  const { nameOf, namesComplete } = labels;
  // SC-016aa (#769): the database refuses to add a person whose application is finished, so they are named with
  // the reason instead of being offered. A failed read is unknown: those people stay on the list.
  const candidateStatuses = await sessionStatuses(client, companyId, recruitmentId, notInSession);
  const notAddable = new Set(candidateStatuses.rows.filter(row => applicationFinished(row)).map(row => row.id));
  const available = notInSession.filter(id => !notAddable.has(id));
  const offShortlist = new Set(listed ? Array.from(finalistIds).filter(id => !listed.includes(id)) : []);
  // SC-016z: a failed read is unknown — it is said once and never shown as a finished application.
  const finished = new Set((applicationStatuses?.rows ?? []).filter(row => applicationFinished(row)).map(row => row.id));
  const offShortlistOpen = Array.from(offShortlist).filter(id => !finished.has(id));
  const usedRevisions = new Set(session.stages.map(stage => stage.definitionId));
  // SC-016ae: an exercise that cannot be parsed is said, unless it is plainly a competency test (never on this list).
  let unreadableExercise = false;
  const acDefinitions = (exercises?.rows ?? []).filter(row => !usedRevisions.has(row.id)).flatMap(row => {
    try { const definition = parseExerciseDefinition(row.definition); return definition.kind === 'assessment_center' ? [{ id: row.id, version: row.version, title: definition.title }] : []; }
    catch { if ((row.definition as { kind?: unknown } | null)?.kind !== 'competency_test') unreadableExercise = true; return []; }
  });
  const assessors = isOwner && status === 'open'
    ? Array.from(new Set([company.owner_id, ...(team ?? []).filter(row => row.role === 'recruiter').map(row => row.user_id)])) : [];
  const processOpen = editable && status === 'open';

  return frame(<>
    <h2>{session.session.title}</h2>
    <p><strong>{statusLabel[status]}</strong>{session.session.openedAt && <> · otwarta {when(session.session.openedAt)}</>}{session.session.closedAt && <> · zamknięta {when(session.session.closedAt)}</>}</p>
    {closedReason && status !== 'closed' && <p role="status">{`${closedReason} ${SESSION_NOT_EDITABLE_TEXT}`}</p>}
    <p><a href={`${recruitmentPath}/assessment-center/export`} download>Pobierz CSV</a> — podsumowanie ocen i uzgodnień sesji (bez wyniku ogólnego i rankingu).</p>

    <h2>Plan pokrycia kompetencji</h2>
    <dl>{report.coverage.map(row => <div key={row.competency}><dt>{row.competency}</dt>
      <dd>{row.coveredBy.length ? row.coveredBy.join('; ') : <strong>Brak etapu oceniającego tę kompetencję</strong>}</dd></div>)}</dl>
    {report.uncovered.length > 0 && <p role="alert">Sesji nie można otworzyć: {report.uncovered.length === 1 ? 'kompetencja bez etapu' : 'kompetencje bez etapu'} — {report.uncovered.join(', ')}.</p>}

    <h2>Etapy</h2>
    {!report.stages.length && <p>Brak etapów.</p>}
    <ol>{report.stages.map(stage => <li key={stage.id}><strong>{stage.title}</strong> — {stageTypeLabel(stage.type)}; ćwiczenie: {stage.exerciseTitle}
      {stage.counterpartBrief && <p className="cv-text">Rola rozmówcy: {stage.counterpartBrief}</p>}</li>)}</ol>
    {exercises?.failed && <p role="alert">Nie udało się wczytać wszystkich ćwiczeń Assessment Center. Odśwież stronę.</p>}
    {unreadableExercise && <p role="alert">Co najmniej jednego ćwiczenia nie da się odczytać, więc nie można go tu wybrać. <Link href={`${recruitmentPath}/exercises`}>Zobacz zadania tej rekrutacji</Link></p>}
    {canAddStage && (acDefinitions.length
      ? <AcSessionForm action={addAcSessionStage.bind(null, route)} legend="Dodaj etap" button="Dodaj etap" saved="Dodano etap.">
        <label>Rodzaj<select name="kind">{acStageTypes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label>Nazwa etapu<input name="title" maxLength={200} required /></label>
        <label>Ćwiczenie Assessment Center (dokładna wersja)<select name="revision">{acDefinitions.map(row => <option key={row.id} value={row.id}>{row.title} — wersja {row.version}</option>)}</select></label>
        <label>Rola człowieka w symulacji (tylko dla symulacji, co najmniej 10 znaków)<textarea name="counterpart" maxLength={2000} /></label>
      </AcSessionForm>
      : !exercises?.failed && !unreadableExercise && <p>Aby dodać etap, najpierw <Link href={`${recruitmentPath}/exercises/new`}>utwórz ćwiczenie Assessment Center</Link> z kryteriami oceny.</p>)}

    {isOwner && editable && status === 'draft' && report.stages.length > 0 && <AcSessionForm key={report.stages.length} action={removeLastAcSessionStage.bind(null, route)}
      legend="Korekta planu" button="Usuń ostatni etap" saved="Usunięto ostatni etap."><p>Etapów nie edytuje się w miejscu. Przed otwarciem sesji można cofnąć ostatnio dodany etap i dodać go ponownie.</p></AcSessionForm>}

    <h2>Finaliści</h2>
    <p>{report.finalistAdvice.message} Twardy limit: {AC_FINALIST_LIMIT}. Finalistą może być tylko osoba z shortlisty tej rekrutacji.</p>
    {!isOwner && editable && status !== 'closed' && <p>Finalistów dodaje właściciel firmy.</p>}
    {status !== 'closed' && !listed && <p role="alert">Nie udało się sprawdzić shortlisty. Odśwież stronę.</p>}
    {!namesComplete && <p role="alert">Nie udało się wczytać wszystkich nazwisk. Osoby bez nazwiska są podpisane „Finalista”. Odśwież stronę.</p>}
    {(applicationStatuses?.complete === false || !candidateStatuses.complete) && <p role="alert">Nie udało się sprawdzić statusu zgłoszeń. Odśwież stronę.</p>}
    {canAddFinalist && listed && (available.length
      ? <AcSessionForm action={addAcSessionFinalist.bind(null, route)} legend="Dodaj finalistę z shortlisty" button="Dodaj finalistę" saved="Dodano finalistę.">
        <label>Osoba<select name="application">{available.map(id => <option key={id} value={id}>{nameOf(id)}</option>)}</select></label>
      </AcSessionForm>
      : !notAddable.size && <p>Na shortliście nie ma kolejnych osób do dodania.</p>)}
    {notAddable.size > 0 && <p>{`Zgłoszenie zakończone lub wycofane, więc nie można dodać do sesji: ${Array.from(notAddable, nameOf).join(', ')}.`}</p>}

    {isOwner && editable && status === 'draft' && <AcSessionForm action={setAcSessionStatus.bind(null, route, 'open')} legend="Otwarcie sesji"
      button="Otwórz sesję" saved="Sesja została otwarta."><p>Po otwarciu plan i etapy są zamrożone. Sesja otworzy się tylko wtedy, gdy każda kompetencja ma etap, który ją ocenia.</p>
      {finished.size > 0 && <p role="alert">Zakończone lub wycofane zgłoszenie: {Array.from(finished, nameOf).join(', ')}. W otwartej sesji nie da się zapisać dla takiej osoby niczego ani usunąć jej z sesji. Najpierw usuń ją z sesji.</p>}
      {offShortlistOpen.length > 0 && <p role="alert">Poza shortlistą: {offShortlistOpen.map(nameOf).join(', ')}. Po otwarciu sesji nie da się zapisać niczego nowego dla osoby spoza shortlisty ani usunąć jej z sesji. Najpierw dodaj ją z powrotem do shortlisty albo usuń z sesji.</p>}
      {!listed && <p role="alert">Nie wiadomo, czy wszyscy finaliści są nadal na shortliście. Odśwież stronę przed otwarciem sesji.</p>}
      {packageState === 'missing' && <p role="status">{AC_PACKAGE_MISSING_TEXT}</p>}</AcSessionForm>}
    {isOwner && editable && status === 'open' && <AcSessionForm action={setAcSessionStatus.bind(null, route, 'closed')} legend="Zamknięcie sesji"
      button="Zamknij sesję" saved="Sesja została zamknięta."><p>Po zamknięciu raport pozostaje dostępny, ale nie można dodawać kolejnych zapisów.</p></AcSessionForm>}

    <h2>Raport sesji</h2>
    <p>Kolejność finalistów to kolejność dodania do sesji — nie jest rankingiem.</p>
    {!report.finalists.length && <p>Brak finalistów.</p>}
    {report.finalists.map((finalist, finalistIndex) => {
      const raw = session.finalists[finalistIndex];
      const isFinished = finished.has(finalist.applicationId);
      const finalistOpen = processOpen && !isFinished;
      return <article key={finalist.applicationId}>
        <h3>{nameOf(finalist.applicationId)}</h3>
        {isFinished && <p className="notice"><strong>{FINALIST_FINISHED_TEXT}</strong>{editable && ` ${status === 'draft'
          ? `Przed otwarciem sesji ${isOwner ? 'usuń tę osobę z sesji' : 'poproś właściciela firmy o usunięcie tej osoby z sesji'}.`
          : 'W tej sesji nie da się zapisać dla niej niczego nowego. Wcześniejsze zapisy zostają.'}`}</p>}
        {!isFinished && offShortlist.has(finalist.applicationId) && <p className="notice"><strong>Ta osoba nie jest już na shortliście.</strong>{editable && <> {status === 'draft'
          ? `Przed otwarciem sesji dodaj ją z powrotem do shortlisty albo ${isOwner ? 'usuń z sesji' : 'poproś właściciela firmy o usunięcie jej z sesji'}.`
          : 'Dopóki nie wróci na shortlistę, w tej sesji nie da się zapisać dla niej niczego nowego. Wcześniejsze zapisy zostają. Aby pracować dalej, dodaj ją z powrotem do shortlisty.'}
          {' '}<Link href={`${recruitmentPath}/applications/${finalist.applicationId}/screening`}>Otwórz analizę i shortlistę tej osoby</Link></>}</p>}
        {isOwner && editable && status === 'draft' && <AcSessionForm action={removeAcSessionFinalist.bind(null, route, finalist.applicationId)}
          legend="Korekta listy finalistów" button="Usuń z sesji" saved="Usunięto finalistę z sesji."><p>Możliwe tylko przed otwarciem sesji, dopóki dla tej osoby nic nie zapisano.</p></AcSessionForm>}
        {finalist.textHidden && <p role="status">Masz jeszcze nieoddany niezależny arkusz dla tej osoby. Do czasu jego oddania nie pokazujemy tego, co zapisali inni asesorzy i ekspert (informacji zwrotnych, dowodów zmiany, notatek), żeby nie wpływało to na Twoją ocenę. Praca kandydata pozostaje widoczna.</p>}

        <h4>Braki dowodów</h4>
        {finalist.evidenceGaps.length
          ? <ul>{finalist.evidenceGaps.map((gap, index) => <li key={index}><strong>{gap.competency}</strong>{gap.stageTitle && <> · {gap.stageTitle}</>}: {acEvidenceGapText(gap, who)}</li>)}</ul>
          : <p>{AC_NO_GAPS}</p>}

        <h4>Dowody według kompetencji</h4>
        {finalist.competencies.map(item => <section key={item.competency}><h5>{item.competency}</h5>
          {!item.hasEvidence && <p><strong>{AC_NO_DATA}</strong> — żaden asesor nie zapisał jeszcze dowodu dla tej kompetencji.</p>}
          {item.evidence.map(row => <div key={row.stageId}><p><em>{row.stageTitle}</em></p>
            {row.assessors.map((assessor, index) => <div key={assessor.authorId}><strong>Asesor {index + 1} · {who(assessor.authorId)}</strong>: {ratingLabel(assessor.rating)}
              {assessor.hasEvidence ? <><p className="cv-text">{assessor.evidence}</p><p className="cv-text">Okoliczności: {assessor.context}</p></> : <p>{AC_NO_DATA}</p>}</div>)}
            <p>{acAgreementText(row.agreement, who)}</p>
          </div>)}
        </section>)}

        <h4>Etapy: arkusze, pierwsza próba i poprawiona praca</h4>
        {session.stages.map((stage, stageIndex) => {
          const { pair } = raw.stages[stageIndex], attempt = finalist.attempts[stageIndex];
          const isAssessor = pair.state === 'ready' && pair.sheets.some(sheet => sheet.authorId === user.id);
          const withheld = finalist.textHidden ? AC_TEXT_WITHHELD : AC_NO_DATA;
          const entry = (kind: Parameters<typeof recordAcSessionEntry>[3]) => recordAcSessionEntry.bind(null, route, finalist.applicationId, stage.id, kind);
          return <section key={stage.id}><h5>{stage.title}</h5>
            {pair.state === 'unassigned' && <p>Asesorzy: {AC_NO_DATA} — nie przypisano.</p>}
            {/* SC-016ag (#815): nieudany odczyt zespołu to nie brak asesorów, więc mówimy o odczycie. */}
            {pair.state === 'unassigned' && isOwner && finalistOpen && (!team
              ? <p role="alert">Nie udało się wczytać listy asesorów. <a href={`${recruitmentPath}/assessment-center`}>Spróbuj ponownie</a></p>
              : assessors.length >= 2
              ? <AcSessionForm action={assignAcSessionPair.bind(null, route, stage.id, finalist.applicationId)} legend="Przypisz dwóch niezależnych asesorów" button="Przypisz asesorów" saved="Przypisano asesorów.">
                {(['first', 'second'] as const).map((name, index) => <label key={name}>Asesor {index + 1}
                  <select name={name} defaultValue={assessors[index]}>{assessors.map(id => <option key={id} value={id}>{who(id)}</option>)}</select></label>)}
              </AcSessionForm>
              : <p>Do niezależnej oceny potrzeba dwóch asesorów z dostępem do rekrutacji.</p>)}
            {pair.state === 'restricted' && <p>Arkusze tego etapu widzą tylko dwaj przypisani asesorzy i właściciel firmy.</p>}
            {/* SC-016y, SC-016z: a sheet cannot be submitted outside an open process or for a finished application (ac_lock_application); a closed session keeps the link as before. */}
            {pair.state === 'pending' && <p>{pair.ownSubmitted === false
              ? ((editable && !isFinished) || status === 'closed'
                ? <Link href={`${recruitmentPath}/applications/${finalist.applicationId}/exercises/${stage.definitionId}`}>Oddaj swój niezależny arkusz</Link>
                : 'Twój niezależny arkusz nie został oddany.')
              : 'Porównanie arkuszy będzie dostępne po oddaniu obu. Do tego czasu żaden asesor nie widzi arkusza drugiego.'}</p>}
            {pair.state === 'ready' && !pair.reconciliation && (isAssessor && finalistOpen
              ? <AcSessionForm action={recordAcReconciliation.bind(null, route, pair.pairId)} legend="Uzgodnienie ocen" button="Zapisz uzgodnienie" saved="Zapisano uzgodnienie. Czeka na odpowiedź drugiego asesora.">
                <p>Uzgodniona ocena musi być jedną z dwóch oddanych ocen. Jeśli pozostajecie przy różnych ocenach, zapisz rozbieżność — obie oceny zostaną w raporcie.</p>
                {stage.definition.criteria.map((criterion, index) => {
                  const given = pair.sheets.map(sheet => sheet.observations[index].rating);
                  const differ = given[0] !== given[1];
                  return <fieldset key={index}><legend>{criterion.competency}: {ratingLabel(given[0])} / {ratingLabel(given[1])}</legend>
                    <label>Wynik<select name="outcome" defaultValue="agreed"><option value="agreed">Uzgodniona ocena</option>{differ && <option value="discrepancy">Jawna rozbieżność</option>}</select></label>
                    <label>Uzgodniona ocena<select name="rating" defaultValue={given[0]}>{Array.from(new Set(given)).map(value => <option key={value} value={value}>{ratingLabel(value)}</option>)}</select></label>
                    <label>Uzasadnienie albo opis rozbieżności<textarea name="note" minLength={10} maxLength={2000} required /></label>
                  </fieldset>;
                })}
              </AcSessionForm>
              : <p>Uzgodnienie: {AC_NO_DATA} — zapisuje je jeden z dwóch asesorów tego etapu.</p>)}
            {pair.state === 'ready' && pair.reconciliation && pair.reconciliation.confirmation === null && isAssessor && pair.reconciliation.recordedBy !== user.id && finalistOpen
              && <AcSessionForm action={confirmAcReconciliation.bind(null, route, pair.pairId)} legend="Odpowiedź na zapis uzgodnienia" button="Zapisz odpowiedź" saved="Zapisano odpowiedź.">
                <label>Odpowiedź<select name="verdict"><option value="confirmed">Potwierdzam zapis</option><option value="disputed">Nie zgadzam się z zapisem</option></select></label>
                <label>Powód niezgody (wymagany przy niezgodzie)<textarea name="note" maxLength={2000} /></label>
              </AcSessionForm>}
            {status === 'closed' && isAssessor && (!pair.reconciliation || (pair.reconciliation.confirmation === null && pair.reconciliation.recordedBy !== user.id))
              && <p role="status">{AC_SESSION_CLOSED_TEXT}</p>}

            <dl>
              <dt>Pierwsza próba</dt><dd>{attempt.firstAttempt ? <><span className="cv-text">{attempt.firstAttempt.work}</span> ({who(attempt.firstAttempt.authorId)}, {when(attempt.firstAttempt.createdAt)})</> : AC_NO_DATA}</dd>
              <dt>Informacja zwrotna asesora</dt><dd>{attempt.feedback ? <><span className="cv-text">{attempt.feedback.feedback}</span> ({who(attempt.feedback.authorId)}, {when(attempt.feedback.createdAt)})</> : withheld}</dd>
              <dt>Poprawiona praca</dt><dd>{attempt.revisedAttempt ? <><span className="cv-text">{attempt.revisedAttempt.work}</span> ({who(attempt.revisedAttempt.authorId)}, {when(attempt.revisedAttempt.createdAt)})</> : AC_NO_DATA}</dd>
              <dt>Dowód zmiany</dt><dd>{attempt.changeProof ? <><strong>{changeLabel(attempt.changeProof.assessment)}</strong>. Co się zmieniło: <span className="cv-text">{attempt.changeProof.changes}</span>
                {attempt.changeProof.evidence ? <> Dowód: <span className="cv-text">{attempt.changeProof.evidence}</span></> : <> Dowód: {AC_NO_DATA}</>} ({who(attempt.changeProof.authorId)}, {when(attempt.changeProof.createdAt)})</> : withheld}</dd>
            </dl>
            {finalistOpen && !attempt.firstAttempt && <AcSessionForm action={entry('first_attempt')} legend="Zapisz pierwszą próbę" button="Zapisz pierwszą próbę" saved="Zapisano pierwszą próbę. Tego zapisu nie można zmienić.">
              <label>Praca finalisty w pierwszej próbie (co najmniej 20 znaków)<textarea name="work" minLength={20} maxLength={20000} required /></label></AcSessionForm>}
            {finalistOpen && !finalist.textHidden && attempt.firstAttempt && !attempt.feedback && isAssessor && <AcSessionForm action={entry('feedback')} legend="Informacja zwrotna asesora" button="Zapisz informację zwrotną" saved="Zapisano informację zwrotną.">
              <label>Informacja zwrotna po pierwszej próbie (co najmniej 20 znaków)<textarea name="feedback" minLength={20} maxLength={8000} required /></label></AcSessionForm>}
            {finalistOpen && !finalist.textHidden && attempt.feedback && !attempt.revisedAttempt && <AcSessionForm action={entry('revised_attempt')} legend="Zapisz poprawioną pracę" button="Zapisz poprawioną pracę" saved="Zapisano poprawioną pracę. Pierwsza próba pozostaje bez zmian.">
              <label>Poprawiona praca finalisty (co najmniej 20 znaków)<textarea name="work" minLength={20} maxLength={20000} required /></label></AcSessionForm>}
            {finalistOpen && !finalist.textHidden && attempt.revisedAttempt && !attempt.changeProof && isAssessor && <AcSessionForm action={entry('change_proof')} legend="Dowód zmiany" button="Zapisz dowód zmiany" saved="Zapisano dowód zmiany.">
              <label>Co się zmieniło między pierwszą próbą a poprawioną pracą (co najmniej 20 znaków)<textarea name="changes" minLength={20} maxLength={8000} required /></label>
              <label>Ocena dowodu<select name="assessment">{acChangeAssessments.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <label>Dowód zmiany — konkretny fragment pracy (pozostaw pusty przy „Niewystarczające dane”)<textarea name="evidence" maxLength={4000} /></label></AcSessionForm>}
          </section>;
        })}

        <h4>Konsultacja eksperta</h4>
        {!finalist.textHidden && !finalist.expertNotes.length && <p>{AC_NO_DATA}</p>}
        <ul>{finalist.expertNotes.map((note, index) => <li key={index}><span className="cv-text">{note.note}</span> ({who(note.authorId)}, {when(note.createdAt)})</li>)}</ul>
        {finalistOpen && <AcSessionForm key={finalist.expertNotes.length} action={recordAcSessionEntry.bind(null, route, finalist.applicationId, null, 'expert_consultation')}
          legend="Dodaj notatkę z konsultacji eksperta" button="Dodaj notatkę" saved="Dodano notatkę.">
          <label>Notatka (co najmniej 10 znaków). Wcześniejszych notatek nie można zmienić.<textarea name="note" minLength={10} maxLength={8000} required /></label></AcSessionForm>}
      </article>;
    })}
  </>);
}
