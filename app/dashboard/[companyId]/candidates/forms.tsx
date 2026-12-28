"use client";
import { useActionState, useState } from "react";
import { unstable_rethrow } from "next/navigation";
import { addCandidate, assignCandidate, updateCandidate } from "./actions";
import { SubmitButton } from "../../../components/submit-button";
import type { Candidate } from "../../../../lib/supabase/database.types";
import { unknownCandidateEdit, type EditorState } from "../../../../lib/write-result";

const fields = [['first_name','Imię',100,'text'],['last_name','Nazwisko',100,'text'],['email','E-mail (opcjonalnie)',254,'email'],['phone','Telefon (opcjonalnie)',40,'tel']] as const;
function CandidateFields({values,onChange}: {values:Record<string,string>;onChange:(values:Record<string,string>)=>void}) {
  return fields.map(([name,label,maxLength,type]) => <label key={name}>{label}<input name={name} type={type} maxLength={maxLength} required={name==='first_name'||name==='last_name'} value={values[name] ?? ''} onChange={e=>onChange({...values,[name]:e.target.value})}/></label>);
}
export function CandidateForm({companyId}: {companyId: string}) {
  const [state, action] = useActionState(addCandidate.bind(null, companyId), {});
  const [values, setValues] = useState<Record<string,string>>({});
  return <form action={action}>{state.error && <p role="alert">{state.error}</p>}
    <CandidateFields values={values} onChange={setValues}/>
    <SubmitButton>Zapisz kandydata</SubmitButton>
  </form>;
}
// SC-005ay (#1081): wartości i wersja wiersza (updated_at) pochodzą z tego samego odczytu. Odświeżenie karty przez inny
// formularz nie zmienia ani jednych, ani drugiej, więc cudza zmiana nie zostanie nadpisana.
export function CandidateDetailsForm({candidate}: {candidate:Pick<Candidate,'id'|'company_id'|'first_name'|'last_name'|'email'|'phone'|'updated_at'>}) {
  const [updatedAt,setUpdatedAt] = useState(candidate.updated_at);
  const [values,setValues] = useState<Record<string,string>>({first_name:candidate.first_name,last_name:candidate.last_name,email:candidate.email ?? '',phone:candidate.phone ?? ''});
  const [state,action] = useActionState(async (previous:EditorState,form:FormData):Promise<EditorState> => {
    try {
      const result = await updateCandidate(candidate.company_id,candidate.id,updatedAt,previous,form);
      if(result.updatedAt) setUpdatedAt(result.updatedAt);
      return result;
    } catch(error) { unstable_rethrow(error); return {error:unknownCandidateEdit,unknown:true}; }
  },{});
  return <details><summary>Popraw dane kandydata</summary><form action={action} onReset={event => event.preventDefault()}>{state.error && <p role="alert">{state.error}</p>}{state.saved && <p role="status">Dane kandydata są zapisane.</p>}
    <CandidateFields values={values} onChange={setValues}/>
    <SubmitButton>Zapisz zmiany</SubmitButton>
  </form></details>;
}
export function AssignmentForm({companyId,candidateId,recruitments}: {companyId:string;candidateId:string;recruitments:{id:string;name:string}[]}) {
  const [state, action] = useActionState(assignCandidate.bind(null,companyId,candidateId),{});
  const [selected,setSelected] = useState('');
  // SC-005z (#848): bez tego odmowa cofa listę wyboru do pierwszej rekrutacji.
  return <form action={action} onReset={event => event.preventDefault()}>{state.error && <p role="alert">{state.error}</p>}{state.saved && <p role="status">Przypisano do rekrutacji.</p>}
    <label>Rekrutacja<select name="recruitment_id" required value={selected} onChange={e=>setSelected(e.target.value)}><option value="" disabled>Wybierz rekrutację</option>{recruitments.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
    <SubmitButton>Przypisz do rekrutacji</SubmitButton>
  </form>;
}
