'use client';
import {useActionState,useEffect,useId,useRef,useState} from 'react';
import type {BehaviorRoute} from '../../../../../lib/behavior-context';
import type {ExerciseDefinition} from '../../../../../lib/exercise-definition';
import type {CompetencyAccess} from '../../../../../lib/competency-staff';
import type {CompetencyObservation} from '../../../../../lib/competency-test';
import {competencyAccessRevocable} from '../../../../../lib/competency-access';
import {issueCompetencyGrant,rotateCompetencyGrant,revokeCompetencyGrant,saveCompetencyReview,type CompetencyActionState} from './competency-actions';

function Status({state}:{state:CompetencyActionState}) {
 return <>{state.error&&<p role="alert">{state.error}</p>}{state.message&&<p role="status">{state.message}</p>}
 {state.link&&<section><h3>Jednorazowy podgląd linku</h3><p>Skopiuj link i przekaż go kandydatowi własnym kanałem. Po odświeżeniu nie pokażemy go ponownie. Nie publikuj linku.</p>
 {state.linkNote&&<p>{state.linkNote}</p>}
 <label>Link do testu<textarea readOnly value={state.link} rows={3} spellCheck={false}/></label>
 <button type="button" onClick={()=>window.location.reload()}>Zamknij podgląd linku</button></section>}</>;
}
type GrantProps={route:BehaviorRoute;definitionId:string;grant?:CompetencyAccess;canIssue:boolean};
type GrantAction=(state:CompetencyActionState,form:FormData)=>Promise<CompetencyActionState>;
function useGrantAction(command:GrantAction,showLink:(link:string|undefined)=>void){
 const [requestKey,setRequestKey]=useState('');useEffect(()=>setRequestKey(crypto.randomUUID()),[]);
 const retry=useRef<GrantAction|null>(null);
 const [state,action,pending]=useActionState(async(previous:CompetencyActionState,form:FormData):Promise<CompetencyActionState>=>{
  // Preserve the original operation/revision as well as its key until a known
  // receipt. A refreshed row must not turn an uncertain retry into a rotation.
  const current=retry.current??=command;
  showLink(undefined);
  try{
   // Only the unknown flag goes back to the server, never the one-time link.
   const result=await current(previous.unknown?{unknown:true}:{},form);
   if(result.confirmed){retry.current=null;setRequestKey(crypto.randomUUID());}
   showLink(result.link);
   return result;
  }catch{return {error:'Nie znamy wyniku operacji. Ponów ją, aby sprawdzić zapis. Poprzedniego podglądu linku nie należy używać.',unknown:true};}
 },{});
 return {state,action,pending,requestKey};
}
// SC-014am (#1136): wymiana i odwołanie najpierw mówią, co się stanie. Fokus trafia na treść, nie na przycisk, a panel otwiera
// się pod klikniętym przyciskiem, więc podwójne kliknięcie ani podwójny Enter niczego nie potwierdzą.
const grantChanges={
 rotate:{title:'Wymienić link do testu?',confirm:'Potwierdź wymianę linku',text:['Obecny link przestanie działać od razu. Na otwartej już stronie testu kandydat nic więcej nie zapisze ani nie wyśle.',
  'Nowy link pokażemy tylko raz. Trzeba go przekazać kandydatowi, bo nie wysyłamy go sami.',
  'Terminy się nie zmienią. Jeśli kandydat już rozpoczął test, zapisany szkic będzie pod nowym linkiem, a niezapisany tekst nie.']},
 revoke:{title:'Odwołać dostęp do testu?',confirm:'Potwierdź odwołanie dostępu',text:['Obecny link nie będzie już działać. Na otwartej już stronie testu kandydat nic więcej nie zapisze ani nie wyśle.',
  'Jeśli kandydat rozpoczął test i go nie wysłał, nie dokończy go, a jego szkicu nie zobaczysz. Odpowiedź już wysłana zostaje.',
  'Nie można tego cofnąć: na tym ekranie nie wydasz tej osobie nowego dostępu do tej wersji testu.']},
} as const;
function ConfirmGrantChange({kind,disabled,onCancel}:{kind:keyof typeof grantChanges;disabled:boolean;onCancel:()=>void}){
 const panel=useRef<HTMLElement>(null),id=useId(),{title,confirm,text}=grantChanges[kind];
 useEffect(()=>panel.current?.focus(),[]);
 return <section ref={panel} tabIndex={-1} className="notice" aria-labelledby={id}><h3 id={id}>{title}</h3>{text.map(line=><p key={line}>{line}</p>)}
 <div className="actions"><button disabled={disabled}>{confirm}</button><button type="button" disabled={disabled} onClick={onCancel}>Anuluj</button></div></section>;
}
export function CompetencyGrantForm({route,definitionId,grant,canIssue}:GrantProps){
 const [visibleLink,setVisibleLink]=useState<string>();
 const issue=issueCompetencyGrant.bind(null,route,definitionId);
 const rotate=rotateCompetencyGrant.bind(null,route,grant?.grantId??'',grant?.revision??0);
 const revoke=revokeCompetencyGrant.bind(null,route,grant?.grantId??'');
 const {state,action,pending,requestKey}=useGrantAction(grant?rotate:issue,setVisibleLink);
 const {state:revoked,action:revokeAction,pending:revoking,requestKey:revokeKey}=useGrantAction(revoke,setVisibleLink);
 const [asking,setAsking]=useState<keyof typeof grantChanges>();
 // Panel znika dopiero z wynikiem, żeby w trakcie wysyłania nic nie przesunęło się pod kursor.
 useEffect(()=>setAsking(undefined),[state,revoked]);
 const busy=pending||revoking,opener=useRef<HTMLButtonElement>(null);
 // Ponowienie po nieznanym wyniku dotyczy operacji już potwierdzonej, więc wysyła ją od razu.
 const opens=(kind:keyof typeof grantChanges)=>({type:'button' as const,'aria-expanded':asking===kind,ref:asking===kind?opener:undefined,onClick:()=>setAsking(kind)});
 const confirmation=(kind:keyof typeof grantChanges)=>asking===kind&&<ConfirmGrantChange kind={kind} disabled={busy} onCancel={()=>{opener.current?.focus();setAsking(undefined);}}/>;
 const stopped=grant&&!competencyAccessRevocable(grant);
 // SC-014aj (#1115): React resetuje formularz po każdej akcji, także odmownej; bez blokady wpisane godziny wracały do 24.
 // Po sukcesie pole znika razem z pojawieniem się grantu, więc wartości nie trzeba czyścić.
 return <div>{!stopped&&canIssue&&<form action={action} onReset={event=>event.preventDefault()}>
  <input type="hidden" name="requestKey" value={requestKey}/>
  {!grant&&<label>Rozpoczęcie w ciągu (godzin)<input type="number" name="hours" min={1} max={168} defaultValue={24} required/></label>}
  <button disabled={busy||!requestKey||asking==='revoke'} {...grant&&!state.unknown?opens('rotate'):{}}>{grant?'Rotuj link i unieważnij poprzedni':'Wydaj dostęp do tej wersji'}</button>
  {confirmation('rotate')}
 </form>}
 <Status state={{...state,link:busy||stopped?undefined:visibleLink}}/>
 {grant&&!stopped&&<form action={revokeAction}><input type="hidden" name="requestKey" value={revokeKey}/>
 <button disabled={busy||!revokeKey||asking==='rotate'} {...!revoked.unknown?opens('revoke'):{}}>Odwołaj dostęp</button>
 {confirmation('revoke')}</form>}
 <Status state={revoked}/></div>;
}
// SC-014af (#1079): zapis tworzy pełną nową wersję, więc formularz zaczyna od poprzedniej oceny (previous). Pusty start
// kasowałby oceny kryteriów, których rekruter nie poprawia.
export function CompetencyReviewForm({route,attemptId,version,definition,previous}:{route:BehaviorRoute;attemptId:string;version:number;definition:ExerciseDefinition;previous?:CompetencyObservation[]}){
 const [state,action,pending]=useActionState(saveCompetencyReview.bind(null,route,attemptId,version),{});
 const [rows,setRows]=useState(()=>definition.criteria.map((_,i)=>{
  const row=previous?.find(item=>item.criterionIndex===i);
  return {rating:row?.rating??'insufficient_data' as string,evidence:row?.evidence??''};
 }));
 function update(index:number,field:'rating'|'evidence',value:string){
  setRows(current=>current.map((row,i)=>i===index?{...row,[field]:value}:row));
 }
 // A resolved action can contain an error. Retain the draft through React's
 // native form reset; a successfully revalidated review remounts with a new key.
 return <form action={action} onReset={event=>event.preventDefault()}><h3>Ocena rekrutera — nowa wersja</h3><p>Oceń wyłącznie dowody w oddanej pracy. Cytat musi dokładnie odpowiadać tekstowi kandydata.</p>
 {previous&&<p>Pola zawierają poprzednią ocenę. Zmień tylko to, co chcesz poprawić; pozostałe kryteria przejdą do nowej wersji bez zmian.</p>}
 {definition.criteria.map((criterion,i)=><fieldset key={i}><legend>{criterion.competency}</legend>
 <p>Poniżej: {criterion.below}</p><p>Zgodnie: {criterion.meets}</p><p>Powyżej: {criterion.above}</p>
 <label>Poziom<select name={'rating-'+i} value={rows[i].rating} onChange={event=>update(i,'rating',event.target.value)}>
 <option value="insufficient_data">Brak wystarczających danych</option><option value="below">Poniżej wymagań</option>
 <option value="meets">Zgodnie z wymaganiami</option><option value="above">Powyżej wymagań</option></select></label>
 <label>Dokładny cytat (puste przy braku danych)<textarea name={'evidence-'+i} maxLength={10000} rows={3} value={rows[i].evidence} onChange={event=>update(i,'evidence',event.target.value)}/></label>
 </fieldset>)}<button disabled={pending}>Zapisz ocenę z dowodami</button><Status state={state}/></form>;
}
