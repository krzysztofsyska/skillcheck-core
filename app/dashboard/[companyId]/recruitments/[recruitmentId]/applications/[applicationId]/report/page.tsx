import Link from 'next/link';
import { notFound } from 'next/navigation';
import { companyAccess } from '../../../../../../../../lib/company-access';
import { brandedTitle } from '../../../../../../../../lib/brand-server';
import { ScreeningNotFoundError } from '../../../../../../../../lib/screening-flow';
import { isUuid, screeningPath, type ScreeningRoute } from '../../../../../../../../lib/screening-ui';
import {
  CandidateReportError, loadCandidateReport, noMissingDataDisclaimer,
  requirementStatusLabels, type CandidateReport, type CandidateRequirement,
} from '../../../../../../../../lib/candidate-report';
import { candidateReportWithdrawnMessage, exportHistoryView, isApplicationWithdrawn, loadCandidateReportExportHistory } from '../../../../../../../../lib/candidate-report-export';
import { closedProcessNotice, closedProcessStaleText } from '../../../../../../../../lib/screening-closed';
import {
  loadCompetencyReportSection, type CompetencyReportSection, type CompetencyReportTest,
} from '../../../../../../../../lib/candidate-report-competency';
import {
  loadExercisesReportSection, type ExerciseReportItem, type ExercisesReportSection,
} from '../../../../../../../../lib/candidate-report-exercises';
import { loadStagesReportSection, type StagesReportSection } from '../../../../../../../../lib/candidate-report-stages';
import { criterionKindLabels, requirementMarkLabels, requirementMarkOrder, type RequirementMark } from '../../../../../../../../lib/requirement-flags';
import styles from '../screening/screening.module.css';
import printStyles from './candidate-report-print.module.css';
import { PrintReportButton } from '../../../report/print-button';

export const dynamic = 'force-dynamic';
// Bez danych kandydata w tytule i w adresie strony.
// SC-020-C: tytuł (także nagłówek wydruku/PDF) w marce klienta, jeśli jest opublikowana.
export async function generateMetadata({ params }: { params: Promise<{ companyId: string }> }) {
  const { companyId } = await params;
  return { title: await brandedTitle(companyId, 'Raport kandydata'), robots: { index: false, follow: false }, referrer: 'no-referrer' as const };
}

const groupHeadings: Record<RequirementMark, string> = {
  required: 'Wymagania konieczne',
  unmarked: 'Wymagania nieoznaczone',
  additional: 'Wymagania dodatkowe',
};
const groupIntros: Record<RequirementMark, string> = {
  required: 'Rekruter oznaczył te wymagania jako konieczne na tym stanowisku.',
  unmarked: 'Nikt jeszcze nie zdecydował, czy te wymagania są konieczne, czy dodatkowe. Oznacz je w profilu stanowiska.',
  additional: 'Rekruter oznaczył te wymagania jako dodatkowe.',
};

function RequirementCard({ requirement }: { requirement: CandidateRequirement }) {
  return <article className={`${styles.criterion} ${printStyles.requirement}`}>
    <p>{criterionKindLabels[requirement.kind]}</p>
    <h4>{requirement.text}</h4>
    <p><strong>{requirementStatusLabels[requirement.status]}</strong>
      {requirement.corrected && <small> · skorygowane przez rekrutera</small>}</p>
    {requirement.status === 'in_progress' &&
      <p className="notice">Analiza tego wymagania jeszcze się nie skończyła. To nie znaczy, że w CV nic o nim nie ma.</p>}
    {requirement.status === 'rejected' &&
      <p className="notice">Rekruter odrzucił ten wiersz analizy. Pytanie ustal samodzielnie na podstawie wymagania.</p>}
    {requirement.status === 'legacy' &&
      <p className="notice">Ta analiza jest starszego typu i nie zawiera cytatów z CV dla tego wymagania.</p>}
    {!!requirement.quotes.length && <>
      <h5>Cytat z CV</h5>
      {requirement.quotes.map((quote, index) => <blockquote key={index} className={printStyles.quote}>{quote.quote}
        <footer><small>Pozycja w sprawdzonym tekście CV: {quote.start}–{quote.end}</small></footer></blockquote>)}
    </>}
    {requirement.missingInfo && <><h5>Czego brakuje</h5><p>{requirement.missingInfo}</p></>}
    {requirement.question && <><h5>Pytanie na rozmowę</h5><p>{requirement.question}</p></>}
  </article>;
}

// R2-B: wynik testu kompetencji oceniony przez człowieka. Treść kandydata to
// zwykły tekst w JSX (nigdy HTML). Bez wyniku zbiorczego i bez rankingu.
function CompetencyTestCard({ test, evaluatePath }: { test: CompetencyReportTest; evaluatePath: string }) {
  if (test.state === 'in_progress') {
    return <article className={`${styles.criterion} ${printStyles.requirement}`}>
      <p>Wersja zadania {test.definitionVersion}</p>
      <p><strong>W trakcie</strong> — kandydat jeszcze nie oddał odpowiedzi.</p>
    </article>;
  }
  const { review } = test;
  // Karta testu może być dłuższa niż strona A4: dzielimy ją między kryteriami,
  // a pojedyncze kryterium z cytatem zostaje w całości.
  return <article className={`${styles.criterion} ${printStyles.competencyTest}`}>
    <p>Wersja zadania {test.definitionVersion}</p>
    <h4>{test.title}</h4>
    {!review
      ? <p><strong>Odpowiedź oddana — czeka na ocenę rekrutera.</strong>
        {' '}<a href={evaluatePath} className={printStyles.noPrint}>Oceń odpowiedź</a></p>
      : <>
        <p><strong>Ocenione przez człowieka</strong> · wersja oceny {review.version}</p>
        <p><small>Ocenił(a): {review.reviewer} · {new Date(review.reviewedAt).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw' })} (Warszawa)</small></p>
        <p>Kryteria z cytatem z odpowiedzi: {review.evidencedCriteria} z {review.totalCriteria}.</p>
        {review.criteria.map(criterion => <div key={criterion.criterionIndex} className={printStyles.requirement}>
          <h5>{criterion.competency}</h5>
          <p><strong>{criterion.ratingLabel}</strong></p>
          {criterion.rubric && <p><small>Opis poziomu w rubryce: {criterion.rubric}</small></p>}
          {criterion.evidence
            ? <blockquote className={printStyles.quote}>{criterion.evidence}
              <footer><small>Cytat z odpowiedzi kandydata wskazany przez oceniającego</small></footer></blockquote>
            : <p>Oceniający nie wskazał cytatu — za mało danych w odpowiedzi. To nie jest niska ocena.</p>}
        </div>)}
      </>}
  </article>;
}

function CompetencySection({ section, base }: { section: CompetencyReportSection; base: string }) {
  if (section.kind === 'hidden') return null;
  return <div>
    <h2>Test kompetencji</h2>
    <p>Poziomy i cytaty wskazał człowiek oceniający odpowiedź kandydata według rubryki zadania.
      Ocena dotyczy tej wersji zadania i nie jest decyzją o zatrudnieniu.</p>
    {section.kind === 'list'
      ? <>{section.tests.map(test => <CompetencyTestCard key={test.attemptId} test={test}
          evaluatePath={`${base}/exercises?attempt=${test.attemptId}`} />)}
        {section.truncated && <p><small>Pokazujemy najnowsze testy. Pozostałe są w zakładce zadań.</small></p>}</>
      : <p role="status">{section.message}</p>}
  </div>;
}

// R2-B: czas wpisu w raporcie zawsze w strefie Warszawy.
function warsawTime(value: string): string {
  return `${new Date(value).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw' })} (Warszawa)`;
}

// R2-B: ćwiczenie AC ocenione przez człowieka (poziom per kryterium i notatka
// obserwatora jako dowód). Tekst to zwykły tekst w JSX. Bez wyniku zbiorczego.
function ExerciseCard({ exercise, exercisesPath }: { exercise: ExerciseReportItem; exercisesPath: string }) {
  return <article className={`${styles.criterion} ${printStyles.exerciseCard}`}>
    <p>Wersja ćwiczenia {exercise.definitionVersion}</p>
    <h4>{exercise.title}</h4>
    <p><strong>{exercise.statusLabel}</strong>
      {' '}<a href={`${exercisesPath}/${exercise.definitionEntryId}`} className={printStyles.noPrint}>Otwórz ćwiczenie</a></p>
    {exercise.observation
      ? <p><small>Obserwacja w wersji {exercise.observation.version} · zapisał(a): {exercise.observation.observer}
        {' '}· {warsawTime(exercise.observation.observedAt)}</small></p>
      : <p>Ćwiczenie nie ma jeszcze obserwacji.</p>}
    <p>Kryteria z notatką obserwatora: {exercise.evidencedCriteria} z {exercise.totalCriteria}.</p>
    {exercise.observation && exercise.criteria.map(criterion => <div key={criterion.criterionIndex} className={printStyles.requirement}>
      <h5>{criterion.competency}</h5>
      <p><strong>{criterion.ratingLabel}</strong></p>
      {criterion.observerNote
        ? <blockquote className={printStyles.quote}>{criterion.observerNote}
          <footer><small>Notatka obserwatora</small></footer></blockquote>
        : <p>Brak notatki obserwatora — za mało danych z ćwiczenia. To nie jest niska ocena.</p>}
    </div>)}
  </article>;
}

function ExercisesSection({ section, base }: { section: ExercisesReportSection; base: string }) {
  return <div>
    <h2>Ćwiczenia</h2>
    <p>Poziomy i notatki wpisał człowiek obserwujący ćwiczenie kandydata.
      Ocena dotyczy tej wersji ćwiczenia i nie jest decyzją o zatrudnieniu.</p>
    {section.kind === 'list'
      ? <>{section.exercises.map(exercise => <ExerciseCard key={exercise.definitionEntryId} exercise={exercise}
          exercisesPath={`${base}/exercises`} />)}
        {section.truncated && <p><small>Pokazujemy najnowsze ćwiczenia. Pozostałe są w zakładce ćwiczeń.</small></p>}</>
      : <p role="status">{section.message}</p>}
  </div>;
}

// R2-B: etapy rekrutacji i ręczna decyzja rekrutera — zapis decyzji człowieka,
// nie rekomendacja systemu. Bez notatek z rozmów.
function StagesSection({ section, base }: { section: StagesReportSection; base: string }) {
  return <div>
    <h2>Etapy rekrutacji</h2>
    {section.kind !== 'list' ? <p role="status">{section.message}</p> : <>
      <p>Aktualny etap: <strong>{section.currentStage}</strong>
        {' '}<a href={`${base}/assessments`} className={printStyles.noPrint}>Etapy oceny</a></p>
      {section.stages.length
        ? <ol className={printStyles.stageList}>{section.stages.map(stage => <li key={`${stage.sequence}-${stage.name}`}>
          {stage.current ? <strong>{stage.name} (aktualny)</strong> : stage.name}</li>)}</ol>
        : <p>Brak zdefiniowanych etapów.</p>}
      <h3>Historia przesunięć</h3>
      {section.moves.length
        ? <ul className={printStyles.stageList}>{section.moves.map((move, index) => <li key={index}>
          {move.fromStage} → {move.toStage} · {move.actor} · {warsawTime(move.at)}</li>)}</ul>
        : <p>Brak wcześniejszych przesunięć.</p>}
      {section.movesTruncated && <p><small>Pokazujemy najnowsze przesunięcia. Pełna historia jest w zakładce „Etapy oceny”.</small></p>}
      <h3>Decyzja rekrutera</h3>
      <p>Zapis decyzji wpisanej ręcznie przez człowieka, nie rekomendacja systemu.</p>
      {section.decision
        ? <div className={printStyles.requirement}><p><strong>{section.decision.label}</strong></p>
          {section.decision.reason && <p className={printStyles.quote}>Uzasadnienie: {section.decision.reason}</p>}</div>
        : <p>Żadna decyzja nie została podjęta.</p>}
      {section.decisions.length > 0 && <>
        <h4>Historia decyzji</h4>
        <ul className={printStyles.stageList}>{section.decisions.map((decision, index) => <li key={index} className={printStyles.quote}>
          {decision.previousDecision} → {decision.newDecision} · {decision.actor} · {warsawTime(decision.at)}
          <br />Uzasadnienie: {decision.reason}</li>)}</ul>
        {section.decisionsTruncated && <p><small>Pokazujemy najnowsze decyzje. Pełna historia jest w zakładce „Etapy oceny”.</small></p>}
      </>}
    </>}
  </div>;
}

export default async function CandidateReportPage({ params }: { params: Promise<ScreeningRoute> }) {
  const route = await params;
  const { companyId, recruitmentId, applicationId } = route;
  const { client, company, user, canEdit } = await companyAccess(companyId);
  if (!Object.values(route).every(isUuid)) notFound();
  const base = `/dashboard/${companyId}/recruitments/${recruitmentId}`;
  let report: CandidateReport;
  try { report = await loadCandidateReport(client, route); }
  catch (error) {
    if (error instanceof ScreeningNotFoundError) notFound();
    if (error instanceof CandidateReportError) {
      return <main className="workspace"><section><Link href={base}>← Rekrutacja</Link>
        <h1>Raport kandydata</h1><p role="status" className="notice">{error.message}</p>
        <Link href={`${base}/applications/${applicationId}/report`}>Odśwież raport</Link></section></main>;
    }
    throw error;
  }
  const { summary } = report;
  // SC-015-D2: błąd odczytu historii daje neutralny komunikat, nigdy nie psuje raportu.
  const exportHistory = exportHistoryView(await loadCandidateReportExportHistory(client, route));
  // R2-B: błąd odczytu testu daje neutralny komunikat, nigdy nie psuje raportu.
  // R2-B: ćwiczenia i etapy — każdy błąd odczytu to neutralny komunikat w sekcji.
  const viewer = { userId: user.id, ownerId: company.owner_id ?? null, canEdit };
  const [competency, exercises, stages, withdrawn] = await Promise.all([
    loadCompetencyReportSection(client, route, viewer),
    loadExercisesReportSection(client, route, viewer),
    loadStagesReportSection(client, route, viewer),
    isApplicationWithdrawn(client, route),
  ]);

  return <main className={`workspace ${styles.screening} ${printStyles.reportRoot}`}><section>
    <Link href={base} className={printStyles.noPrint}>← Rekrutacja</Link>
    <p className="eyebrow">SKILLCHECK · RAPORT KANDYDATA</p>
    <h1>Raport kandydata</h1>
    <p>{report.recruitmentName} · {report.positionTitle}</p>
    <p><small>Zgłoszenie {applicationId.slice(0, 8)} · wygenerowano {new Date(report.generatedAt).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw' })} (Warszawa)</small></p>
    <p className="notice">Raport zestawia wymagania stanowiska z informacjami z CV i wspiera ocenę człowieka.
      Nie jest decyzją o zatrudnieniu i nie zawiera wyniku ogólnego. {noMissingDataDisclaimer}</p>
    {/* Zwykły odnośnik, nie <Link>: prefetch nie może tworzyć wpisów audytu pobrania (SC-015-D). */}
    <div className={printStyles.noPrint}><PrintReportButton /></div>
    {withdrawn
      ? <p className={printStyles.noPrint} role="status">{candidateReportWithdrawnMessage}</p>
      : <p className={printStyles.noPrint}><a href={`${base}/applications/${applicationId}/report/export`} download>Pobierz CSV</a>
        {' '}<small>Każde pobranie jest zapisywane (kto i kiedy).</small></p>}
    <details className={printStyles.noPrint}>
      <summary>Historia eksportu</summary>
      {exportHistory.kind === 'list'
        ? <><ul>{exportHistory.items.map(item => <li key={item.key}>{item.when} · {item.who}</li>)}</ul>
          {exportHistory.truncated && <p><small>Pokazujemy 50 ostatnich pobrań.</small></p>}</>
        : <p role="status">{exportHistory.message}</p>}
    </details>

    <h2>Podsumowanie</h2>
    {/* SC-015h: zakończony proces — jedno zdanie o powodzie, bez zaproszenia do nowej analizy. */}
    {report.closedReason && <p role="status" className="notice">{closedProcessNotice(report.closedReason)}</p>}
    {!report.analysisStatus && (report.closedReason
      ? <p role="status">Dla tego zgłoszenia nie ma jeszcze analizy CV.</p>
      : <p role="status">Dla tego zgłoszenia nie ma jeszcze analizy CV.
      {' '}<Link href={screeningPath(route)}>Uruchom analizę</Link>, aby wypełnić raport.</p>)}
    {(report.analysisStatus === 'pending' || report.analysisStatus === 'processing') &&
      <p role="status">Analiza CV jeszcze trwa. Wymagania czekają na wynik — to nie to samo co brak informacji w CV.</p>}
    {(report.analysisStatus === 'failed' || report.analysisStatus === 'cancelled') &&
      <p role="status">Ostatnia analiza nie zakończyła się wynikiem. <Link href={screeningPath(route)}>Sprawdź jej stan</Link>.</p>}
    {report.legacyAnalysis && (report.closedReason
      ? <p className="notice">Zakończona analiza nie zawiera pełnej macierzy dowodów (starszy format lub brak wyników).</p>
      : <p className="notice">Zakończona analiza nie zawiera pełnej macierzy dowodów (starszy format lub brak wyników).
      {' '}<Link href={screeningPath(route)}>Uruchom nową analizę</Link>.</p>)}
    {report.reanalysisRequested && (report.closedReason
      ? <p className="notice">Rekruter odesłał tę analizę do powtórzenia, więc jej wyniki nie są tu pokazywane jako aktualne.</p>
      : <p className="notice">Rekruter odesłał tę analizę do powtórzenia, więc jej wyniki nie są tu pokazywane jako aktualne.
      {' '}<Link href={screeningPath(route)}>Uruchom analizę ponownie</Link>.</p>)}
    {report.stale && (report.closedReason
      ? <p className="notice">{closedProcessStaleText}</p>
      : <p className="notice">CV albo wymagania zmieniły się po tej analizie, więc wynik może być nieaktualny.
      {' '}<Link href={screeningPath(route)}>Uruchom analizę ponownie</Link>.</p>)}
    {!summary.requiredTotal
      ? <p>Żadne wymaganie nie jest jeszcze oznaczone jako konieczne. Oznacz wymagania w profilu stanowiska,
          żeby raport zaczynał się od tych, na których Ci zależy.</p>
      : <p>Z {summary.requiredTotal} wymagań koniecznych: {summary.requiredSupported} ma potwierdzenie w CV,
          {' '}{summary.requiredGaps} wymaga wyjaśnienia na rozmowie, {summary.requiredPending} czeka na wynik analizy
          albo na sprawdzenie przez człowieka.</p>}
    <p>Pozostałe wymagania: {summary.unmarkedTotal} nieoznaczonych, {summary.additionalTotal} dodatkowych.</p>
    {report.analysisVersion !== null && <p><small>Analiza w wersji {report.analysisVersion}, CV v{report.documentVersion}.</small></p>}

    {requirementMarkOrder.map(mark => {
      const rows = report.requirements.filter(requirement => requirement.mark === mark);
      return <div key={mark}>
        <h3>{groupHeadings[mark]} ({requirementMarkLabels[mark].toLowerCase()})</h3>
        <p>{groupIntros[mark]}</p>
        {/* Zasada pustych sekcji: grupa bez wymagań zostaje na stronie. */}
        {rows.length ? rows.map(requirement => <RequirementCard key={requirement.id} requirement={requirement} />)
          : <p>Brak wymagań w tej grupie.</p>}
      </div>;
    })}

    <CompetencySection section={competency} base={`${base}/applications/${applicationId}`} />
    <ExercisesSection section={exercises} base={`${base}/applications/${applicationId}`} />
    <StagesSection section={stages} base={`${base}/applications/${applicationId}`} />

    <div className={printStyles.noPrint}>
      <h2>Dalsze kroki</h2>
      <ul>
        <li><Link href={screeningPath(route)}>Macierz wymagań i dowodów</Link></li>
        <li><Link href={`${base}/applications/${applicationId}/interview`}>Przygotowanie do rozmowy</Link></li>
        <li><Link href={`${base}/report`}>Porównanie kandydatów</Link></li>
      </ul>
    </div>

    {/* SC-015-C: stopka zawsze widoczna, także na wydruku i w PDF. Bez danych kandydata. */}
    <footer className={printStyles.footer}>
      <p>Raport wspiera ocenę człowieka i nie jest decyzją o zatrudnieniu. Decyzję podejmuje rekruter.</p>
    </footer>
  </section></main>;
}
