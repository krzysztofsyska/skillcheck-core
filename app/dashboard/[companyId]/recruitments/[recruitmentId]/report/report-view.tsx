import { groupStateNotice } from '../../../../../../lib/cv-bulk';
import { kindLabels, matrixVerdictLabels, preselectionGroupLabels, rankingStatusLabel, ratingLabels, reviewedEvidenceAnalysis, shortlistLabel, type ScreeningReport } from '../../../../../../lib/screening-report';
import { buildCandidateComparison, MAX_COMPARISON_CANDIDATES } from '../../../../../../lib/candidate-comparison';
import { noMissingDataDisclaimer, requirementStatusLabels } from '../../../../../../lib/requirement-status';
import { criterionKindLabels, requirementMarkLabels } from '../../../../../../lib/requirement-flags';
import styles from './report.module.css';

const number = (n: number | null) => n === null ? '—' : n.toLocaleString('pl-PL', { maximumFractionDigits: 3 });
export function ScreeningReportView({ report, basePath }: { report: ScreeningReport; basePath: string }) {
  const selected = report.applications.filter(a => a.shortlist);
  const groupsById = new Map((report.groups ?? []).map(g => [g.application_id, g]));
  const comparison = buildCandidateComparison(report, report.requirementFlags ?? []);
  return <>
    <p className="eyebrow">SKILLCHECK · PRESELEKCJA</p><h1>Raport preselekcji</h1>
    <h2>{report.recruitmentName}</h2><p>{report.companyName} · {report.positionTitle}</p>
    <p className={styles.meta}>Wygenerowano: {new Date(report.generatedAt).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw' })} (Warszawa) · {report.version}</p>
    <p className="notice">Raport wspiera ocenę człowieka. Nie jest decyzją o zatrudnieniu. Brak danych nie oznacza niespełnienia wymagań.</p>
    <p>Zgłoszenia: <strong>{report.applications.length}</strong> · W rankingu: <strong>{report.applications.filter(a => a.ranking.rankable).length}</strong>
      {' '}· Wybrane przez człowieka: <strong>{selected.length}</strong></p>
    <h2>Wymagania aktualnego stanowiska</h2>
    {report.requirements.length ? <ul>{report.requirements.map((r, i) => <li key={i}><strong>{kindLabels[r.kind]}:</strong> {r.text}</li>)}</ul> : <p>Brak zdefiniowanych kryteriów.</p>}
    {!!report.groups?.length && <>
      <h2>Preselekcja automatyczna</h2>
      <p>Podział na grupy wynika z analizy AI wszystkich wymagań. To sugestia do weryfikacji przez człowieka, nie decyzja o zatrudnieniu. Plik CSV zawiera tylko identyfikatory zgłoszeń, bez nazwisk.</p>
      <div className={styles.tableWrap}><table className={styles.table}>
        <caption>Kandydaci według grup (najpierw najwyższy wynik)</caption>
        <thead><tr><th scope="col">Grupa</th><th scope="col">Kandydat</th><th scope="col">Wynik</th><th scope="col">Pokrycie</th><th scope="col">Źródło</th></tr></thead>
        <tbody>{report.groups.map(g => <tr key={g.application_id}>
          <td>{preselectionGroupLabels[g.group]}{(g.stale || g.unreviewed) && <><br /><strong>{g.stale ? g.closed_notice ?? groupStateNotice.stale : groupStateNotice.unreviewed}</strong></>}</td>
          <td><a href={`${basePath}/applications/${g.application_id}/screening`}>{g.candidate_name}</a></td>
          <td>{g.stale || g.unreviewed ? '—' : number(g.raw_score)}</td><td>{g.stale || g.unreviewed || g.coverage === null ? '—' : `${number(g.coverage * 100)}%`}</td>
          <td>{g.source === 'manual' ? 'Przeniesione przez człowieka' : 'Automatycznie'}</td>
        </tr>)}</tbody></table></div>
    </>}
    <h2>Porównanie wymagań i kandydatów</h2>
    <p>Wiersze to wymagania aktualnego profilu stanowiska, kolumny to kandydaci — najwyżej {MAX_COMPARISON_CANDIDATES}.
      Najpierw wymagania konieczne, potem nieoznaczone, na końcu dodatkowe. Oznaczenia ustawia się w profilu stanowiska.</p>
    <p className="notice">„Analiza w toku" znaczy, że wynik jeszcze nie jest gotowy — to co innego niż „brak informacji w CV”. {noMissingDataDisclaimer}</p>
    {comparison.omitted > 0 && <p role="status">Pokazano {comparison.candidates.length} z {report.applications.length} kandydatów.
      Pozostałych {comparison.omitted} znajdziesz w tabeli rankingu poniżej.</p>}
    {!comparison.candidates.length ? <p>W tej rekrutacji nie ma jeszcze zgłoszeń.</p>
      : !comparison.rows.length ? <p>Profil stanowiska nie ma jeszcze wymagań do porównania.</p>
      : <div className={styles.tableWrap}><table className={styles.table}>
        <caption>Wymagania stanowiska wobec kandydatów</caption>
        <thead><tr><th scope="col">Wymaganie</th><th scope="col">Oznaczenie</th>
          {comparison.candidates.map(candidate => <th scope="col" key={candidate.applicationId}>
            <a href={`${basePath}/applications/${candidate.applicationId}/report`}>{candidate.applicationId.slice(0, 8)}</a>
            {candidate.shortlisted && <><br /><small>shortlista</small></>}
          </th>)}
        </tr></thead>
        <tbody>{comparison.rows.map(row => <tr key={row.id}>
          <th scope="row"><small>{criterionKindLabels[row.kind]}</small><br />{row.text}</th>
          <td>{requirementMarkLabels[row.mark]}</td>
          {row.cells.map(cell => <td key={cell.applicationId}>
            <strong>{requirementStatusLabels[cell.status]}</strong>
            {cell.corrected && <><br /><small>skorygowane przez rekrutera</small></>}
            {cell.quote && <blockquote className={styles.text}>{cell.quote}</blockquote>}
          </td>)}
        </tr>)}</tbody>
      </table></div>}
    <h2>Ranking i shortlista</h2>
    {!!report.groups?.length && <p className="notice">Dla analiz z macierzą dowodów system nie przelicza dowodów automatycznie na miejsce w tej tabeli. Kolejność i wynik pokazuje tabela „Preselekcja automatyczna” powyżej, a o wyborze kandydata decyduje rekruter (np. przenosząc go między grupami).</p>}
    <p>Wynik i pokrycie pochodzą z rankingu (wynik oznaczony „(grupa)” pochodzi z tabeli grup). Pokrycie to udział kryteriów, dla których są wystarczające dane. Sugestia obejmuje maksymalnie {report.targetSize} osób.</p>
    {!report.applications.length ? <p>W tej rekrutacji nie ma jeszcze zgłoszeń.</p> : <div className={styles.tableWrap}><table className={styles.table}>
      <caption>Ranking oraz shortlista zapisana przez człowieka</caption>
      <thead><tr><th scope="col">Miejsce</th><th scope="col">Zgłoszenie</th><th scope="col">Status</th><th scope="col">Wynik</th><th scope="col">Pokrycie</th><th scope="col">Sugestia</th><th scope="col">Shortlista</th></tr></thead>
      <tbody>{report.applications.map(app => { const { ranking: r, shortlist } = app; const group = groupsById.get(r.application_id);
        // Only a human-reviewed evidence-matrix analysis with a current group shows the group score; never a misleading 0%.
        const evidence = reviewedEvidenceAnalysis(app);
        const grouped = evidence && !!group && !group.stale && !group.unreviewed && r.raw_score === null;
        return <tr key={r.application_id}>
        <td>{number(r.rank)}</td><td><a href={`#application-${r.application_id}`}>{r.application_id.slice(0, 8)}</a></td>
        <td>{rankingStatusLabel(app, !!group && !group.stale && !group.unreviewed)}</td><td>{grouped ? <>{number(group!.raw_score)} <small>(grupa)</small></> : number(r.raw_score)}</td>
        <td>{evidence || r.coverage === null ? '—' : `${number(r.coverage * 100)}%`}</td>
        <td>{r.suggested_shortlist ? 'Tak' : 'Nie'}</td><td>{shortlistLabel(shortlist)}</td>
      </tr>; })}</tbody></table></div>}
    <h2>Shortlista człowieka</h2>
    {!selected.length ? <p>Nikt nie został jeszcze wybrany. Sugestia systemu nie jest zapisaną shortlistą.</p> : <ul>{selected.map(({ ranking: r, shortlist: s }) => <li key={r.application_id}>
      <strong>{r.application_id.slice(0, 8)}</strong> — {shortlistLabel(s)}. Wybór {s!.source === 'manual' ? 'ręczny' : 'z sugestii'}, {new Date(s!.selected_at).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw' })} (Warszawa).
    </li>)}</ul>}
    <h2>Oceny i dowody po sprawdzeniu przez człowieka</h2>
    {report.applications.map(({ ranking: r, criteria }) => <article className={styles.application} id={`application-${r.application_id}`} key={r.application_id}>
      <h3>Zgłoszenie {r.application_id.slice(0, 8)}</h3><p className={styles.meta}>{r.application_id}</p>
      <p>{rankingStatusLabel({ ranking: r, criteria }, !!groupsById.get(r.application_id) && !groupsById.get(r.application_id)!.stale && !groupsById.get(r.application_id)!.unreviewed)} · Polityka: {r.ranking_policy_version}</p>
      <p className={styles.controls}><a href={`${basePath}/applications/${r.application_id}/screening`}>Otwórz preselekcję zgłoszenia</a>
        {' · '}<a href={`${basePath}/applications/${r.application_id}/report`}>Raport kandydata</a></p>
      {!criteria.length ? <p>Brak aktualnych, zatwierdzonych dowodów do raportu. Sprawdź status zgłoszenia.</p> : criteria.map(c => <section className={styles.criterion} key={c.id}>
        <h4>{kindLabels[c.kind]}: {c.text}</h4>{c.matrixVerdict
          ? <p><strong>{matrixVerdictLabels[c.matrixVerdict]}</strong>{c.reviewedChange ? ' · Skorygowane przez człowieka' : ' · Sprawdzone przez człowieka'}</p>
          : <p><strong>{ratingLabels[c.rating]}</strong>{c.reviewedChange && <> · Korekta człowieka (ocena AI: {ratingLabels[c.aiRating]})</>}</p>}
        {c.explanation && <p className={styles.text}>{c.explanation}</p>}
        {c.evidence.length ? c.evidence.map((e, i) => <blockquote className={styles.text} key={i}>{e.quote}<footer>Pozycja w zatwierdzonym tekście CV: {e.start}–{e.end}</footer></blockquote>) : <p>Brak cytatów.</p>}
      </section>)}
    </article>)}
  </>;
}
