"use client";
import { useActionState, useState, type ChangeEvent } from "react";
import { unstable_rethrow } from "next/navigation";
import { savePosition, saveProfile, createRecruitment } from "./actions";
import { behaviorAreas, requirementLevels } from "../../../lib/position-fields";
import { unknownPositionEdit, unknownProfile, type EditorState } from "../../../lib/write-result";
import type { Position, CompanyProfile } from "../../../lib/supabase/database.types";
import { SubmitButton } from "../../components/submit-button";
function Feedback({state}: {state: EditorState}) {
  return <>{state.error && <p role="alert" className="notice">{state.error}</p>}{state.saved && <p role="status" className="notice">Zapisano.</p>}</>;
}
function useFields() {
  const [values, setValues] = useState<Record<string,string>>({});
  return (name: string, initial = "") => ({
    name, value: values[name] ?? initial,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
      const value = event.target.value;
      setValues(current => ({...current, [name]: value}));
    },
  });
}
// SC-005be (#1107): pola i wersja stanowiska (updated_at) pochodzą z tego samego odczytu. Odświeżenie strony przez inny
// formularz ani odmowa zapisu ich nie zmieniają, więc ponowienie nie nadpisze cudzej zmiany.
export function PositionForm({companyId, position: current}: {companyId:string;position?:Position}) {
  const field = useFields();
  const [position] = useState(current);
  const [state, action] = useActionState(!position ? savePosition.bind(null, companyId, null) : async (previous: EditorState, form: FormData): Promise<EditorState> => {
    // SC-005bd (#1109): ostrzeżenie i zaznaczone potwierdzenie zostają po odmowie, żeby ponowienie nie pytało drugi raz.
    const warned = previous.confirm && {confirm: previous.confirm};
    try {
      const result = await savePosition(companyId, {id: position.id, updatedAt: position.updated_at}, previous, form);
      return result.notice ? result : {...warned, ...result};
    } catch (error) { unstable_rethrow(error); return {...warned, error: unknownPositionEdit, unknown: true}; }
  }, {});
  // SC-005z (#848): React resetuje formularz po każdej akcji, także odmownej; lista wyboru wracała wtedy
  // do pierwszej pozycji i ponowny zapis wysłałby inną wartość niż wybrana.
  return <form action={action} onReset={event => event.preventDefault()}><Feedback state={state}/>
    <label>Jak nazywa się stanowisko?<input {...field("title",position?.title)} required maxLength={200}/></label>
    <label>Po co tworzysz to stanowisko? Jaki problem ma rozwiązać?<textarea {...field("description",position?.description ?? "")} rows={3} maxLength={10000}/></label>
    <label>Jakie zadania będzie wykonywać ta osoba?<small>Jedno zadanie w każdym wierszu.</small><textarea {...field("tasks",position?.tasks.join("\n"))} rows={5} required/></label>
    <label>Po czym poznasz, że dobrze wykonuje pracę?<small>Wpisz mierzalne rezultaty (KPI), każdy w osobnym wierszu.</small><textarea {...field("kpis",position?.kpis.join("\n"))} rows={4} required/></label>
    <label>Jak samodzielnie ma pracować?<select {...field("autonomy_level",String(position?.autonomy_level ?? ""))} required>
      <option value="" disabled>Wybierz poziom</option>
      <option value="1">1 — Szczegółowe instrukcje i częste wsparcie</option><option value="2">2 — Własna praca według ustalonych zasad</option>
      <option value="3">3 — Samodzielne decyzje w swoim zakresie</option><option value="4">4 — Samodzielne rozwiązywanie złożonych problemów</option><option value="5">5 — Wyznaczanie kierunku i odpowiedzialność za obszar</option>
    </select></label>
    <label>Jakie umiejętności i wiedza są potrzebne?<small>Jedna kompetencja w każdym wierszu.</small><textarea {...field("required_competencies",position?.required_competencies.join("\n"))} rows={4}/></label>
    <fieldset><legend>Sposób działania — wymagania stanowiska</legend><p>Oceń wymagany poziom zachowań zawodowych dla tego stanowiska.</p>
      <div className="field-grid">{behaviorAreas.map(([key,label]) => <label key={key}>{label}<select {...field(key,position?.required_behaviors.find(s=>s.startsWith(label+": "))?.slice(label.length+2) ?? "Standardowy")} required>{requirementLevels.map(level=><option key={level}>{level}</option>)}</select></label>)}</div>
    </fieldset>
    {state.confirm && <div role="alert" className="notice"><p>{state.confirm}</p><label><input type="checkbox" name="confirm" value="yes" required/> Rozumiem, zapisz zmiany mimo to</label></div>}
    {state.notice && <p role="status" className="notice">{state.notice}</p>}
    <SubmitButton>{position ? "Zapisz zmiany" : "Zapisz profil stanowiska"}</SubmitButton>
  </form>;
}
// SC-005bg (#1125): pola i wersja profilu (updated_at) pochodzą z tego samego odczytu, jak w PositionForm; po własnym zapisie
// formularz bierze wersję z odpowiedzi, więc kolejna poprawka nie jest fałszywym konfliktem.
export function ProfileForm({companyId, profile: current}: {companyId:string;profile:CompanyProfile|null}) {
  const field = useFields();
  const [profile] = useState(current);
  const [updatedAt, setUpdatedAt] = useState(current?.updated_at ?? null);
  const [state, action] = useActionState(async (previous: EditorState, form: FormData): Promise<EditorState> => {
    try {
      const result = await saveProfile(companyId, updatedAt, previous, form);
      if (result.updatedAt) setUpdatedAt(result.updatedAt);
      return result;
    } catch (error) { unstable_rethrow(error); return unknownProfile; }
  }, {});
  return <form action={action}><Feedback state={state}/>
    <label>Branża<input {...field("industry",profile?.industry ?? "")} maxLength={200}/></label>
    <label>Czym zajmuje się firma?<textarea {...field("description",profile?.description ?? "")} rows={3} maxLength={10000}/></label>
    <label>Środowisko pracy<textarea {...field("work_environment",profile?.work_environment ?? "")} rows={3} maxLength={5000}/></label>
    <label>Wartości firmy<small>Jedna wartość w każdym wierszu.</small><textarea {...field("company_values",profile?.company_values.join("\n"))} rows={3}/></label>
    <SubmitButton>Zapisz profil firmy</SubmitButton>
  </form>;
}
export function RecruitmentForm({companyId,positions}: {companyId:string;positions:Pick<Position,"id"|"title">[]}) {
  const field = useFields();
  const [state,action]=useActionState(createRecruitment.bind(null,companyId),{});
  return <form action={action} onReset={event => event.preventDefault()}><Feedback state={state}/><label>Nazwa rekrutacji<input {...field("name")} maxLength={200} required/></label>
    <label>Stanowisko<select {...field("position_id")} required><option value="" disabled>Wybierz stanowisko</option>{positions.map(p=><option value={p.id} key={p.id}>{p.title}</option>)}</select></label>
    <SubmitButton>Utwórz rekrutację</SubmitButton>
  </form>;
}
