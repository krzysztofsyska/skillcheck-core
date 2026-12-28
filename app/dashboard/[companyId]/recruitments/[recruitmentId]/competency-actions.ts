'use server';
import {revalidatePath} from 'next/cache';
import {loadBehaviorContext,type BehaviorRoute} from '../../../../../lib/behavior-context';
import {accessForSave,accessReadFailed} from '../../../../../lib/action-access';
import {exerciseUuid} from '../../../../../lib/exercise-context';
import {competencyActionError,competencyLinkNote,competencyRefused,parseCompetencyAccess} from '../../../../../lib/competency-staff';
import {evaluateCompetencyTest} from '../../../../../lib/competency-test';
import {staffWorkSample} from '../../../../../lib/competency-staff-response';
import {competencyScreenAccess,competencyScreensMode} from '../../../../../lib/candidate-report-competency';
// `unknown`: nie wiadomo, czy ten albo wcześniejszy zapis z formularza przeszedł; znika dopiero po potwierdzonym sukcesie.
export type CompetencyActionState={error?:string;message?:string;link?:string;linkNote?:string;confirmed?:true;unknown?:true};
// SC-016f: Preview/dev with COMPETENCY_CANDIDATE_PREVIEW (as before) or production with live sales on.
function mode(){return competencyScreensMode(process.env);}
const path=(r:BehaviorRoute)=>`/dashboard/${r.companyId}/recruitments/${r.recruitmentId}/applications/${r.applicationId}/exercises`;
// SC-014r (#831): chwilowy błąd odczytu (także bez kodu) to nie odmowa ani brak wiersza.
const temporary=(error:{code?:string}|null)=>!!error&&!['PT404','42501','PT402','PGRST202','42883'].includes(error.code??'');
type Access=Awaited<ReturnType<typeof loadBehaviorContext>>|{refusal:string}|{checkFailed:string}|{failed:true}|null;
// SC-014s (#849): nic nie wysłano do bazy, więc można bezpiecznie ponowić z tym samym kluczem żądania.
const grantReadFailed='Nie wykonano tej operacji z powodu chwilowego błędu. Spróbuj ponownie.';
const reviewReadFailed='Nie zapisano oceny z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
// SC-014aa (#978): po zerwanym połączeniu, 5xx albo błędzie bez kodu zapis mógł przejść. Ponowienie bez odświeżenia ma ten
// sam klucz żądania, więc nie powtórzy wykonanej operacji; ocenę chroni przed powtórzeniem numer wersji.
const unknownWrite={
 issue:'Nie wiemy, czy dostęp do testu został wydany. Kliknij ponownie „Wydaj dostęp do tej wersji”, aby to sprawdzić. Drugi dostęp nie powstanie.',
 rotate:'Nie wiemy, czy link do testu został wymieniony. Poprzedni link może już nie działać. Nie odświeżaj strony i kliknij ponownie „Rotuj link i unieważnij poprzedni”, aby to sprawdzić. Ta sama wymiana nie wykona się drugi raz.',
 revoke:'Nie wiemy, czy dostęp został odwołany. Link może nadal działać. Kliknij ponownie „Odwołaj dostęp” (to bezpieczne) albo odśwież stronę i sprawdź, czy przy tej wersji testu widać „Dostęp odwołany”.',
 review:'Nie wiemy, czy ocena została zapisana. Skopiuj wpisane cytaty, bo odświeżenie strony je usunie. Potem odśwież stronę i sprawdź, czy widać nową „Wersja oceny”, zanim spróbujesz ponownie.',
} as const;
const reviewChanged='Ocena mogła zostać zapisana przy poprzedniej próbie. Skopiuj wpisane cytaty, odśwież stronę i sprawdź, czy widać nową „Wersja oceny”, zanim spróbujesz ponownie.';
const unknownResult=(kind:keyof typeof unknownWrite):CompetencyActionState=>({error:unknownWrite[kind],unknown:true});
// Błąd odczytu przed zapisem: teraz nic nie wysłano, ale wynik wcześniejszej próby nadal może być nieznany.
const notSent=(state:CompetencyActionState,kind:keyof typeof unknownWrite,error:string):CompetencyActionState=>state.unknown?unknownResult(kind):{error};
// Odmowa ponowienia zachowuje swój tekst, ale nie rozstrzyga, czy wcześniejsza próba przeszła.
const keepUnknown=(state:CompetencyActionState,result:CompetencyActionState):CompetencyActionState=>
 state.unknown&&result.error&&!result.unknown?{error:result.error+' Nadal nie wiemy, czy poprzednia próba przeszła.',unknown:true}:result;
async function access(r:BehaviorRoute):Promise<Access> {
 const current=mode();if(!current)return null;
 const context=await accessForSave(loadBehaviorContext(r));if(!context)return {failed:true};if(!context.canEdit)return null;
 // Production (live sales on): paid WERYFIKACJA or ASSESSMENT CENTER package, read after the access check.
 const screen=await competencyScreenAccess(current,context.client,r.companyId);
 if(screen.checkFailed&&screen.refusal)return {checkFailed:screen.refusal};
 return screen.allowed?context:{refusal:screen.refusal??'Brak uprawnień do zarządzania testem.'};
}
async function grantAction(route:BehaviorRoute,kind:'issue'|'rotate'|'revoke',target:string,revision:number,state:CompetencyActionState,form:FormData):Promise<CompetencyActionState> {
 const context=await access(route);if(!context)return {error:'Brak uprawnień do zarządzania testem.'};
 if('failed' in context)return notSent(state,kind,grantReadFailed);
 if('checkFailed' in context)return notSent(state,kind,context.checkFailed);
 if('refusal' in context)return {error:context.refusal};
 const {client}=context,requestKey=String(form.get('requestKey')??'');
 if(!exerciseUuid.test(target)||!exerciseUuid.test(requestKey))return {error:'Odśwież formularz dostępu.'};
 let origin:URL;
 try{origin=new URL(process.env.COMPETENCY_BROKER_ORIGIN??'');if(origin.protocol!=='https:'||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password)throw new Error();}
 catch{return {error:'Środowisko testów nie jest jeszcze gotowe.'};}
 const status=await client.rpc('list_competency_test_access',{target:route.applicationId});
 // Ten odczyt niczego nie zapisuje: błąd bez kodu odmowy (także przekroczony czas, 57014) jest chwilowy.
 if(status.error)return competencyRefused(status.error)&&status.error.code!=='57014'?{error:competencyActionError(status.error.code)}:notSent(state,kind,grantReadFailed);
 let current:ReturnType<typeof parseCompetencyAccess>;
 try{current=parseCompetencyAccess(status.data);}catch{return notSent(state,kind,grantReadFailed);}
 if(current.cancelled)return {error:'Dostęp do tego zgłoszenia został wycofany.'};
 let result,linkNote='';
 if(kind==='issue'){
  if(!current.shortlisted)return {error:'Wydanie dostępu wymaga aktywnego wpisu na shortliście.'};
  if(current.access.some(g=>g.definitionId===target)){
   revalidatePath(path(route));return {confirmed:true,message:'Ta wersja ma już wydany dostęp. Sekret można zastąpić przez rotację.'};
  }
  const definition=await client.from('exercise_definition_entries').select('id,definition').eq('company_id',route.companyId).eq('recruitment_id',route.recruitmentId).eq('id',target).maybeSingle();
  if(temporary(definition.error))return notSent(state,kind,'Nie wydano dostępu z powodu chwilowego błędu. Spróbuj ponownie.');
  if(definition.error||definition.data?.definition.kind!=='competency_test')return {error:'Nie znaleziono wersji testu.'};
  const hours=Number(form.get('hours'));if(!Number.isInteger(hours)||hours<1||hours>168)return {error:'Termin rozpoczęcia: od 1 do 168 godzin.'};
  // The client cannot choose a company, actor, token or arbitrary target time.
  const startBy=new Date(Date.now()+hours*3600000).toISOString();
  linkNote=competencyLinkNote({startBy,deadlineAt:null});
  result=await client.rpc('create_competency_test_grant',{target_application:route.applicationId,target_definition:target,start_by:startBy,request_key:requestKey});
 }else{
  const grant=current.access.find(g=>g.grantId===target);
  if(!grant)return {error:'Nie znaleziono dostępu w tym zgłoszeniu.'};
  if(kind==='rotate'){
   // SQL checks expected_revision after its idempotency receipt. A retry of an
   // uncertain successful request must retain its original revision and key.
   if(!current.shortlisted||!Number.isSafeInteger(revision)||revision<1)return {error:'Odśwież aktualny dostęp i shortlistę.'};
   linkNote=competencyLinkNote(grant);
   result=await client.rpc('rotate_competency_test_grant',{target,expected_revision:revision,request_key:requestKey});
  }else result=await client.rpc('revoke_competency_test_grant',{target,request_key:requestKey});
 }
 if(result.error)return competencyRefused(result.error)?{error:competencyActionError(result.error.code)}:unknownResult(kind);
 revalidatePath(path(route));
 const value=result.data;
 if(kind==='revoke')return {confirmed:true,message:'Dostęp odwołany. Poprzedni link i sesje są nieważne.'};
 if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.token!=='string'||!/^[0-9a-f]{64}$/.test(value.token))
  return {confirmed:true,message:'Operacja została wcześniej zapisana. Sekretu nie można odczytać ponownie; użyj rotacji.'};
 return {confirmed:true,link:origin.origin+'/zadanie-kompetencyjne#grant='+value.token,linkNote};
}
export async function issueCompetencyGrant(route:BehaviorRoute,definitionId:string,state:CompetencyActionState,form:FormData){return keepUnknown(state,await grantAction(route,'issue',definitionId,0,state,form));}
export async function rotateCompetencyGrant(route:BehaviorRoute,grantId:string,revision:number,state:CompetencyActionState,form:FormData){return keepUnknown(state,await grantAction(route,'rotate',grantId,revision,state,form));}
export async function revokeCompetencyGrant(route:BehaviorRoute,grantId:string,state:CompetencyActionState,form:FormData){return keepUnknown(state,await grantAction(route,'revoke',grantId,0,state,form));}
export async function saveCompetencyReview(route:BehaviorRoute,attemptId:string,version:number,state:CompetencyActionState,form:FormData){return keepUnknown(state,await reviewAction(route,attemptId,version,state,form));}
async function reviewAction(route:BehaviorRoute,attemptId:string,version:number,state:CompetencyActionState,form:FormData):Promise<CompetencyActionState>{
 const context=await access(route);if(!context)return {error:'Brak uprawnień do oceny.'};
 if('failed' in context)return notSent(state,'review',accessReadFailed);
 if('checkFailed' in context)return notSent(state,'review',context.checkFailed);
 if('refusal' in context)return {error:context.refusal};
 if(!exerciseUuid.test(attemptId)||!Number.isSafeInteger(version)||version<0)return {error:'Odśwież wersję oceny.'};
 const {client}=context,response=await client.rpc('read_competency_test_response',{target:attemptId});
 if(temporary(response.error))return notSent(state,'review',reviewReadFailed);
 if(response.error||!response.data||typeof response.data!=='object'||Array.isArray(response.data)||typeof response.data.definitionId!=='string')return {error:'Odpowiedź jest niedostępna.'};
 const definition=await client.from('exercise_definition_entries').select('definition').eq('company_id',route.companyId).eq('recruitment_id',route.recruitmentId).eq('id',response.data.definitionId).maybeSingle();
 if(temporary(definition.error))return notSent(state,'review',reviewReadFailed);
 if(definition.error||!definition.data)return {error:'Wersja zadania jest niedostępna.'};
 let sent=false;
 try{
  const answer=staffWorkSample(response.data,route,attemptId);
  const observations=definition.data.definition.criteria.map((_,i)=>({criterionIndex:i,rating:String(form.get('rating-'+i)??''),evidence:String(form.get('evidence-'+i)??'')}));
  const reviewed=evaluateCompetencyTest(definition.data.definition,{workSample:answer},observations);
  sent=true;
  const result=await client.rpc('save_competency_test_review',{target:attemptId,expected_version:version,observations:reviewed.criterionResults.map(({criterionIndex,rating,evidence})=>({criterionIndex,rating,evidence}))});
  if(result.error&&!competencyRefused(result.error))return unknownResult('review');
  // Konflikt wersji po wyniku nieznanym: najpewniej przeszła poprzednia próba, ale mógł to być też inny zapis.
  if(result.error&&state.unknown&&result.error.code==='PT409')return {error:reviewChanged,unknown:true};
  if(result.error)return {error:competencyActionError(result.error.code)};
  revalidatePath(path(route));return {message:'Zapisano nową wersję oceny z dowodami.'};
 }catch(error){
  // Wyjątek po wysłaniu zapisu (np. z revalidatePath) nie znaczy, że oceny nie ma, i nie trafia na ekran.
  if(sent)return unknownResult('review');
  return {error:error instanceof Error?error.message:'Sprawdź ocenę i cytaty.'};
 }
}
