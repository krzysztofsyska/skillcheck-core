'use client';
import { useActionState, useState } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { SubmitButton } from '../../../../components/submit-button';
import { recruitmentTargets, type RecruitmentTarget } from '../../../../../lib/recruitment-status';
import type { Recruitment } from '../../../../../lib/supabase/database.types';
import { unknownRecruitmentName, unknownRecruitmentStatus, type EditorState } from '../../../../../lib/write-result';
import { changeRecruitmentStatus, renameRecruitment } from './recruitment-actions';

type Props = { recruitment: Pick<Recruitment, 'id' | 'company_id' | 'name' | 'status' | 'updated_at'> };

// SC-005az (#1088): nazwa, od której zaczęła się poprawka, zostaje w stanie. Odświeżenie strony przez inny formularz jej
// nie podmienia, więc cudza zmiana nie zostanie nadpisana.
export function RecruitmentNameForm({ recruitment }: Props) {
  const [before, setBefore] = useState(recruitment.name);
  const [name, setName] = useState(recruitment.name);
  const [state, action] = useActionState(async (previous: EditorState, form: FormData): Promise<EditorState> => {
    try {
      const result = await renameRecruitment(recruitment.company_id, recruitment.id, before, previous, form);
      if (result.name) setBefore(result.name);
      return result;
    } catch (error) { unstable_rethrow(error); return { error: unknownRecruitmentName, unknown: true }; }
  }, {});
  return <details><summary>Zmień nazwę rekrutacji</summary><form action={action} onReset={event => event.preventDefault()}>
    {state.error && <p role="alert">{state.error}</p>}{state.saved && <p role="status">Nazwa rekrutacji jest zapisana.</p>}
    <label>Nazwa rekrutacji<input name="name" required maxLength={200} value={name} onChange={event => setName(event.target.value)}/></label>
    <SubmitButton>Zapisz nazwę</SubmitButton>
  </form></details>;
}

const labels: Record<RecruitmentTarget, string> = { paused: 'Wstrzymaj rekrutację', closed: 'Zamknij rekrutację', open: 'Wznów rekrutację' };

// Każde zdanie opisuje to, co naprawdę robi baza; sprawdza to tests/sc005az-recruitment-edit-database.test.mjs.
function Stops({ target }: { target: 'paused' | 'closed' }) {
  return <>
    <p><strong>Co się zatrzyma:</strong></p>
    <ul>
      <li>Nowe CV: nie wgrasz CV do tej rekrutacji ani nie przypiszesz do niej kandydata. Paczka, która właśnie się wgrywa, może jeszcze dodać osoby, ale bez analizy.</li>
      <li>Nowe analizy CV: nie da się ich uruchomić. Analizy w toku zostaną przerwane i wrócą do puli Twojej firmy.</li>
      <li>Dostęp do testu: nie wydasz nowego, a wydane linki przestaną działać, także w trakcie testu. Czas rozpoczętego testu biegnie dalej.</li>
      <li>Sesja Assessment Center: nie zapiszesz w niej etapów, ocen ani finalistów. Baza odmawia takich zapisów.</li>
      <li>CV z paczki, które czekają na analizę: nie zostaną przeanalizowane. System oznaczy je jako niezakwalifikowane i zwolni ich miejsca w pakiecie. Jeśli wznowisz rekrutację, zanim to zrobi, mogą ruszyć do analizy.</li>
      <li>Zadania: nie dodasz nowych ani nie zapiszesz ich ocen.</li>
    </ul>
    <p><strong>Co zostaje:</strong> kandydaci, ich CV i shortlista. Ta zmiana nie usuwa danych i nie wysyła wiadomości do kandydatów.</p>
    <p><strong>Ranking, wyniki i dowody znikną z raportu rekrutacji i z pliku CSV.</strong> Gotowe analizy CV zostaną zapisane, ale oznaczone jako nieaktualne. Zanim zmienisz status, pobierz raport rekrutacji i plik CSV.</p>
    <p>Wznowienie rekrutacji tych wyników nie przywróci. Żeby wróciły, trzeba zrobić nowe analizy CV i je ocenić; każda zużyje kolejną analizę z puli Twojej firmy.</p>
    {target === 'closed' && <p>Jeśli właściciel firmy ustawił okresy przechowywania danych liczone od zakończenia procesu, mogą zacząć biec po zamknięciu rekrutacji.</p>}
    <p>Rekrutację możesz później wznowić.</p>
  </>;
}
function Reopens() {
  return <>
    <p>Znów będzie można dodawać CV, uruchamiać analizy i wydawać dostęp do testu, o ile stanowisko nie jest zarchiwizowane. Wydane wcześniej linki do testu znów zadziałają, jeśli ich termin nie minął.</p>
    <p>Wcześniejsze analizy CV pozostaną oznaczone jako nieaktualne, więc ranking i wyniki wrócą dopiero po nowych analizach CV i ich ocenie. Nowa analiza zużyje kolejną analizę z puli Twojej firmy.</p>
  </>;
}

// Status i wersja (updated_at) są zawsze z tego samego odczytu, co status widoczny na stronie. Wynik jest jeden dla
// wszystkich przycisków, bo po nieznanym wyniku także inna zmiana musi pamiętać o wcześniejszej próbie.
export function RecruitmentStatusForm({ recruitment }: Props) {
  const { status, updated_at } = recruitment;
  const [state, action] = useActionState(async (previous: EditorState, form: FormData): Promise<EditorState> => {
    try { return await changeRecruitmentStatus(recruitment.company_id, recruitment.id, { status, updated_at }, previous, form); }
    catch (error) { unstable_rethrow(error); return { error: unknownRecruitmentStatus, unknown: true }; }
  }, {});
  return <>
    {state.error && <p role="alert">{state.error}</p>}{state.saved && <p role="status">Status rekrutacji jest zapisany.</p>}
    {recruitmentTargets(status).map(target => <details key={target}><summary>{labels[target]}</summary>
      {target === 'open' ? <Reopens/> : <Stops target={target}/>}
      <form action={action}><input type="hidden" name="status" value={target}/><SubmitButton>{labels[target]}</SubmitButton></form>
    </details>)}
  </>;
}
