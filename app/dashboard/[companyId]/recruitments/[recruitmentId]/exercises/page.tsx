import Link from 'next/link';
import { notFound } from 'next/navigation';
import { exerciseContext, exerciseUuid } from '../../../../../../lib/exercise-context';
import { behaviorSchemaMissing } from '../../../../../../lib/behavior-assessment';
import { exerciseLockedNotice } from '../../../../../../lib/exercise-locked';
import { randomUUID } from 'node:crypto';
import { ExerciseGenerationForm } from '../exercise-generation-form';
import { ExerciseAiAutoReleaseSection } from '../exercise-ai-auto-release-section';
export default async function Exercises({ params, searchParams }: {
  params: Promise<{companyId: string; recruitmentId: string}>; searchParams: Promise<{after?: string}>;
}) {
  const { companyId, recruitmentId } = await params;
  const { client, base, canEdit, editable, recruitment, position } = await exerciseContext(companyId, recruitmentId);
  const generationEnabled=editable && process.env.EXERCISE_AI_ENABLED==='true';
  // Błąd albo wyjątek odczytu profilu firmy: sekcja AI zostaje i mówi, że danych nie udało się odczytać (SC-014o, #819).
  let profileUnreadable=false;
  let companyStamp:string|null=null;
  if(generationEnabled){
    try{
      const company=await client.from('company_profiles').select('updated_at').eq('company_id',companyId).maybeSingle();
      profileUnreadable=Boolean(company?.error);
      companyStamp=company?.data?.updated_at??null;
    }catch{profileUnreadable=true;}
  }
  // Ten sam istniejący, tylko odczytowy RPC co w ExerciseAiAutoReleaseSection. Błąd, wyjątek albo odpowiedź
  // inna niż boolean = tryb nieznany (null): wtedy formularz AI nie jest pokazywany (SC-014m, #811).
  let autoRelease: boolean|null=null;
  if(generationEnabled){
    try{
      const mode=await client.rpc('read_exercise_ai_settings',{target_company:companyId,target_recruitment:recruitmentId});
      const data=mode?.data;
      autoRelease=!mode?.error&&typeof data==='boolean'?data:null;
    }catch{autoRelease=null;}
  }
  const { after } = await searchParams;
  if (after !== undefined && (typeof after !== 'string' || !exerciseUuid.test(after))) notFound();
  let query = client.from('latest_exercise_definitions').select('exercise_id,version,definition').eq('company_id', companyId)
    .eq('recruitment_id', recruitmentId).order('exercise_id').limit(26);
  if (after) query = query.gt('exercise_id', after);
  const result = await query;
  if (result.error && !behaviorSchemaMissing(result.error.code)) throw new Error('Nie udało się wczytać zadań.');
  const rows = result.data?.slice(0,25) ?? [];
  const notice = exerciseLockedNotice({canEdit, recruitment, position});
  return <main className="workspace"><section>
    <Link href={`/dashboard/${companyId}/recruitments/${recruitmentId}`}>← Rekrutacja</Link>
    <h1>Zadania — {recruitment.name}</h1>
    <p>Testy kompetencji i ćwiczenia Assessment Center. Definicja opisuje zadanie i kryteria; nie jest oceną kandydata.</p>
    <ExerciseAiAutoReleaseSection client={client} companyId={companyId} recruitmentId={recruitmentId} canEdit={canEdit} editable={editable}/>
    {result.error ? <p role="status">Moduł zadań nie jest jeszcze dostępny w tym środowisku.</p> : <>
      {notice ? <p role="status">{notice}</p> : editable && <Link href={`${base}/new`}>Utwórz zadanie</Link>}
      {/* Przy nieznanym trybie szczegóły są otwarte, żeby komunikat był widoczny (SC-014m). */}
      {generationEnabled && <details open={autoRelease===null||profileUnreadable}><summary>Przygotuj zadanie z pomocą AI</summary>
        <ExerciseGenerationForm companyId={companyId} recruitmentId={recruitmentId} requestKey={randomUUID()}
          positionStamp={position.updated_at} companyStamp={companyStamp} autoRelease={autoRelease} profileUnreadable={profileUnreadable}/>
      </details>}
      {canEdit && process.env.EXERCISE_AI_ENABLED==='true' && <p><Link href={`${base}/individual-questions`}>Pytania indywidualne z luk w CV (osobno od wspólnego wyniku)</Link></p>}
      {!rows.length && <p>Brak zadań na tej stronie.</p>}
      <ul>{rows.map(row => <li key={row.exercise_id}><Link href={`${base}/${row.exercise_id}`}>{row.definition.title}</Link> — wersja {row.version}, {row.definition.durationMinutes} min</li>)}</ul>
      {after && <Link href={base}>Początek listy</Link>}
      {(result.data?.length ?? 0) > 25 && <p><Link href={`${base}?after=${rows[24].exercise_id}`}>Następne zadania</Link></p>}
    </>}
  </section></main>;
}
