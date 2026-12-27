import { loadBehaviorContext, type BehaviorRoute } from '../../../../../lib/behavior-context';
import { behaviorEditingOpen, behaviorRatings } from '../../../../../lib/behavior-assessment';
import { closedProcessReason, isKnownProcess } from '../../../../../lib/screening-closed';
import type { ExerciseDefinition } from '../../../../../lib/exercise-definition';
import { parseAssessmentCenterPair } from '../../../../../lib/assessment-center-pair';
import { assessmentCenterPreviewEnabled, assessmentCenterScreensMode } from '../../../../../lib/assessment-center-preview';
import { AC_PACKAGE_MISSING_TEXT, loadAcPackageState } from '../../../../../lib/assessment-center-package';
import { paidPackageRefusal, resolvePaidPackageScreen } from '../../../../../lib/paid-package-screens';
import { acAssessorLabels, loadAcAssessorNames, loadAcTeam } from '../../../../../lib/assessment-center-session-export';
import { polishDateTime } from '../../../../../lib/polish-date-time';
import { assignAssessmentCenterPair, submitAssessmentCenterSheet } from './paired-assessor-actions';
import { PairedAssessorAssignmentForm, PairedAssessorForm } from './paired-assessor-form';

// SC-016ai (issue #828): brak funkcji w bazie nie minie po ponowieniu.
const missingFunction = (error: { code?: string }) => ['PGRST202', '42883'].includes(error.code ?? '');

export async function PairedAssessorSheets({ route, definition }: {
  route: BehaviorRoute & { definitionId: string }; definition: ExerciseDefinition;
}) {
  if (!assessmentCenterPreviewEnabled() || definition.kind !== 'assessment_center') return null;
  const { client, company, user, canEdit, application, recruitment, position } = await loadBehaviorContext(route);
  if (!canEdit) return null;
  // SC-016f: production (live sales on) needs the paid package, checked after the access check.
  const screen = await resolvePaidPackageScreen(assessmentCenterScreensMode(), () => loadAcPackageState(client, company.id));
  if (!screen.allowed) return <p role="status">{paidPackageRefusal(screen.state, AC_PACKAGE_MISSING_TEXT)}</p>;
  // SC-016ac (issue #791): dokładny powód zamknięcia; nieznany status nie ma powodu i nie otwiera formularza.
  const known = isKnownProcess({ application, recruitment, position });
  const processOpen = known && behaviorEditingOpen(application.status, recruitment.status, position.status);
  const closedReason = known ? closedProcessReason({ application, recruitment, position }) : null;
  const closedNotice = (blocked: string) => <section><h2>Niezależne arkusze asesorów</h2>
    <p role="status">{closedReason && `${closedReason} `}{blocked}</p>
  </section>;
  // Jedno zdanie dla obu odczytów: nie zdradza, czy para istnieje ani co z drugim arkuszem.
  const retry = () => <p role="alert">Nie udało się wczytać arkuszy asesorów. <a href={`/dashboard/${route.companyId}/recruitments/${route.recruitmentId}/applications/${route.applicationId}/exercises/${route.definitionId}`}>Spróbuj ponownie</a></p>;
  const pair = await client.rpc('ac_find_pair', { application: route.applicationId, revision: route.definitionId });
  if (pair.error) return missingFunction(pair.error) ? <p>Arkusze dwóch asesorów są niedostępne w tym środowisku.</p> : retry();
  if (!pair.data) {
    if (company.owner_id !== user.id) return null;
    if (!processOpen) return closedNotice('Nie można teraz przypisać asesorów.');
    // ROADMAP R3 SC-016o: bez pakietu ASSESSMENT CENTER nie pokazujemy formularza (baza i tak odrzuci PT402).
    const acState = screen.state ?? await loadAcPackageState(client, company.id);
    if (acState === 'missing') return <section><h2>Niezależne arkusze asesorów</h2><p role="status">{AC_PACKAGE_MISSING_TEXT}</p></section>;
    // ROADMAP R3 SC-016w: w formularzu przypisania nazwy asesorów (gdy baza je wyda), inaczej „Członek zespołu N”.
    const [team, names] = await Promise.all([
      loadAcTeam(client, company.id), loadAcAssessorNames(client, company.id, route.recruitmentId),
    ]);
    if (!team) return <p>Nie udało się wczytać asesorów.</p>;
    const who = acAssessorLabels(user.id, company.owner_id, team, names);
    const ids = Array.from(new Set([user.id, ...team.filter(row => row.role === 'recruiter').map(row => row.user_id)]));
    if (ids.length < 2) return <p>Do niezależnej oceny potrzeba dwóch asesorów z dostępem do rekrutacji.</p>;
    return <section><h2>Niezależne arkusze asesorów</h2>
      <PairedAssessorAssignmentForm action={assignAssessmentCenterPair.bind(null, route)} options={ids.map(id => ({ id, label: who(id) }))} />
    </section>;
  }
  const result = await client.rpc('ac_read_pair', { pair_id: pair.data });
  if (result.error) return result.error.code === '42501' || missingFunction(result.error)
    ? <p>Nie udało się wczytać arkuszy.</p> : retry();
  let report;
  try { report = parseAssessmentCenterPair(route.definitionId, definition, result.data); }
  catch { return <p>Nie udało się zweryfikować arkuszy dla tej wersji ćwiczenia.</p>; }
  if (report.state === 'ready') {
    const { sheets } = report;
    // ROADMAP R3 SC-016w: czytelna etykieta zamiast identyfikatora konta; nazwy i zespół czytane dopiero tutaj,
    // po oddaniu obu arkuszy (bez nazw: „Członek zespołu N”, a poza zespołem „Osoba spoza obecnego zespołu”).
    const [team, names] = await Promise.all([
      loadAcTeam(client, company.id), loadAcAssessorNames(client, company.id, route.recruitmentId),
    ]);
    const who = acAssessorLabels(user.id, company.owner_id, team, names);
    return <section><h2>Porównanie dwóch arkuszy</h2>
      <p>Oceny i dowody wymagają przeglądu człowieka. Raport nie podejmuje decyzji o zatrudnieniu.</p>
      {definition.criteria.map((criterion, index) => <article key={index}><h3>{criterion.competency}</h3>
        {sheets[0].evaluation.criteria[index].rating !== sheets[1].evaluation.criteria[index].rating && <p>Różne oceny asesorów</p>}
        {sheets.map((sheet, sheetIndex) => {
          const item = sheet.evaluation.criteria[index];
          return <div key={sheet.authorId}><strong>Asesor {sheetIndex + 1} · {who(sheet.authorId)}</strong>
            <p>Oddano: <time dateTime={sheet.submittedAt}>{polishDateTime(sheet.submittedAt)}</time></p>
            <p>{behaviorRatings.find(([value]) => value === item.rating)?.[1]}</p>
            {item.evidence && <p className="cv-text">{item.evidence}</p>}
            {item.context && <p className="cv-text">Okoliczności: {item.context}</p>}
          </div>;
        })}
      </article>)}
    </section>;
  }
  if (report.ownSubmitted !== false) return <p>Porównanie będzie dostępne po oddaniu obu arkuszy.</p>;
  if (!processOpen) return closedNotice('Nie można teraz oddać niezależnego arkusza.');
  return <section><h2>Niezależna ocena</h2>
    <p>Przy ocenie wpisz dowód (co najmniej 10 znaków) oraz kontekst obserwacji (co najmniej 5 znaków). Przy braku danych pozostaw dowód pusty. Po oddaniu arkusz zostaje zamknięty.</p>
    <PairedAssessorForm action={submitAssessmentCenterSheet.bind(null, route, pair.data)} definition={definition} />
  </section>;
}
