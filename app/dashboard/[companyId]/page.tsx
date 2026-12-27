import Link from "next/link";
import { companyAccess } from "../../../lib/company-access";
import { whiteLabelEnabled } from "../../../lib/white-label-flag";
import { ProfileForm, RecruitmentForm } from "./forms";
import { recruitmentStatusLabel } from "../../../lib/recruitment-status";
const labels:Record<string,string>={draft:"Szkic",active:"Aktywne",archived:"Archiwum"};
type Client=Awaited<ReturnType<typeof companyAccess>>["client"];
const readError="Nie udało się wczytać panelu.";
// Wszystkie stanowiska firmy poza archiwum, od najnowszych. API może uciąć porcję poniżej 500 wierszy bez błędu,
// więc koniec to dopiero pusta porcja. Kursor po id (nie offset): zmiany w trakcie odczytu nie gubią ani nie powtarzają stanowisk.
async function selectablePositions(client:Client,companyId:string) {
  const rows:{id:string;title:string;created_at:string}[]=[];
  for(let after="";;) {
    let query=client.from("positions").select("id,title,created_at").eq("company_id",companyId).neq("status","archived");
    if(after) query=query.gt("id",after);
    const {data,error}=await query.order("id").limit(500);
    if(error) throw new Error(readError);
    if(!data.length) break;
    rows.push(...data);
    after=data[data.length-1].id;
  }
  // Sortowanie jest stabilne: przy równej dacie zostaje kolejność id.
  return rows.sort((a,b)=>a.created_at===b.created_at?0:a.created_at<b.created_at?1:-1).map(({id,title})=>({id,title}));
}
const pageSize=50;
// Numer strony z adresu; wszystko poza zwykłą liczbą od 1 do 99999 (także powtórzony parametr) to pierwsza strona.
const pageNumber=(value:unknown)=>typeof value==="string" && /^[1-9]\d{0,4}$/.test(value)?Number(value):1;
function Pages({label,page,more,href}:{label:string;page:number;more:boolean;href:(page:number)=>string}) {
  return page>1||more ? <nav aria-label={label}>{page>1 && <Link href={href(page-1)}>← Poprzednia </Link>}{more && <Link href={href(page+1)}>Następna →</Link>}</nav> : null;
}
export default async function CompanyDashboard({params,searchParams}:{params:Promise<{companyId:string}>;searchParams?:Promise<Record<string,string|string[]|undefined>>}) {
  const {companyId}=await params;
  const search=await searchParams;
  const positionsPage=pageNumber(search?.positionsPage), recruitmentsPage=pageNumber(search?.recruitmentsPage);
  // Link jednej listy zachowuje stronę drugiej.
  const positionsHref=(page:number)=>`?positionsPage=${page}&recruitmentsPage=${recruitmentsPage}#stanowiska`;
  const recruitmentsHref=(page:number)=>`?positionsPage=${positionsPage}&recruitmentsPage=${page}#rekrutacje`;
  const {client,company,user,canEdit}=await companyAccess(companyId);
  const isOwner=company.owner_id===user.id;
  // Jeden wiersz ponad stronę mówi, czy jest następna. Bez count: strona za końcem to pusta lista, a nie błąd 416 z API.
  const [positionsRead,recruitmentsRead,candidates,profile,selectable]=await Promise.all([
    client.from("positions").select("*").eq("company_id",companyId).order("created_at",{ascending:false}).order("id").range((positionsPage-1)*pageSize,positionsPage*pageSize),
    client.from("recruitments").select("*").eq("company_id",companyId).order("created_at",{ascending:false}).order("id").range((recruitmentsPage-1)*pageSize,recruitmentsPage*pageSize),
    client.from("candidates").select("id",{count:"exact",head:true}).eq("company_id",companyId),
    client.from("company_profiles").select("*").eq("company_id",companyId).maybeSingle(),
    canEdit?selectablePositions(client,companyId):[],
  ]);
  if(positionsRead.error||recruitmentsRead.error||candidates.error||profile.error) throw new Error(readError);
  const positions=positionsRead.data.slice(0,pageSize), recruitments=recruitmentsRead.data.slice(0,pageSize);
  // Tytuły stanowisk spoza bieżącej strony listy; rekrutacji jest najwyżej 50, więc id też.
  const titles=new Map(positions.map(p=>[p.id,p.title]));
  const missing=Array.from(new Set(recruitments.map(r=>r.position_id))).filter(id=>id&&!titles.has(id));
  if(missing.length) {
    const older=await client.from("positions").select("id,title").eq("company_id",companyId).in("id",missing);
    if(older.error) throw new Error(readError);
    for(const p of older.data) titles.set(p.id,p.title);
  }
  return <main className="workspace"><section><nav><Link href="/dashboard">← Twoje firmy</Link></nav><p className="eyebrow">PANEL FIRMY</p><h1>{company.name}</h1>
    {!canEdit && <p className="notice">Masz dostęp tylko do odczytu.</p>}
    {process.env.SC19_PACKAGES_ENABLED === 'true' && <p className="lead"><Link href={`/dashboard/${companyId}/billing`}>Twój pakiet SkillCheck i pozostałe analizy CV →</Link></p>}
    <p className="lead"><Link href={`/dashboard/${companyId}/candidates`}>Kandydaci w bazie firmy: {candidates.count ?? 0}</Link></p>
    <p className="lead"><Link href={`/dashboard/${companyId}/zgody`}>Zgody na kontakt handlowy →</Link></p>
    {isOwner && <p className="lead"><Link href={`/dashboard/${companyId}/eksporty`}>Historia eksportów raportów →</Link></p>}
    {whiteLabelEnabled() && <p className="lead"><Link href={`/dashboard/${companyId}/marka`}>Wygląd panelu w marce firmy →</Link></p>}
    {whiteLabelEnabled() && isOwner && <p className="lead"><Link href={`/dashboard/${companyId}/domeny`}>Adres panelu w domenie firmy →</Link></p>}
    {whiteLabelEnabled() && isOwner && <p className="lead"><Link href={`/dashboard/${companyId}/zmiany-marki`}>Historia zmian marki i domen →</Link></p>}
    <div className="actions">{canEdit && <Link className="button" href={`/dashboard/${companyId}/positions/new`}>Kogo potrzebujesz? Utwórz stanowisko</Link>}</div>
    <h2 id="stanowiska">Stanowiska</h2><p>{positionsPage===1 ? "Ostatnie 50 stanowisk." : `Od najnowszych, strona ${positionsPage}.`}</p>
    {positions.length ? <ul className="companies">{positions.map(p=><li key={p.id}><Link href={`/dashboard/${companyId}/positions/${p.id}`}>{p.title}</Link><span className="badge">{labels[p.status]}</span></li>)}</ul> : positionsPage>1 ? <p>Brak stanowisk na tej stronie. <Link href={positionsHref(1)}>Pierwsza strona</Link></p> : <p>Nie masz jeszcze stanowisk. Zacznij od określenia, kogo potrzebujesz.</p>}
    <Pages label="Strony stanowisk" page={positionsPage} more={positionsRead.data.length>pageSize} href={positionsHref}/>
    <h2 id="rekrutacje">Rekrutacje</h2><p>{recruitmentsPage===1 ? "Ostatnie 50 rekrutacji." : `Od najnowszych, strona ${recruitmentsPage}.`}</p>
    {recruitments.length ? <ul className="companies">{recruitments.map(r=><li key={r.id}><Link href={`/dashboard/${companyId}/recruitments/${r.id}`}>{r.name}</Link><span className="badge">{recruitmentStatusLabel(r.status)}</span><p>{titles.get(r.position_id) ?? "Stanowisko"}</p></li>)}</ul> : recruitmentsPage>1 ? <p>Brak rekrutacji na tej stronie. <Link href={recruitmentsHref(1)}>Pierwsza strona</Link></p> : <p>Brak rekrutacji. Utwórz profil stanowiska, aby rozpocząć.</p>}
    <Pages label="Strony rekrutacji" page={recruitmentsPage} more={recruitmentsRead.data.length>pageSize} href={recruitmentsHref}/>
    {selectable.length>0 && <details><summary>Nowa rekrutacja</summary><RecruitmentForm companyId={companyId} positions={selectable}/></details>}
    <h2>Profil firmy</h2>
    {canEdit ? <ProfileForm companyId={companyId} profile={profile.data}/> : <><p>{profile.data?.industry}</p><p>{profile.data?.description || "Profil nie został jeszcze uzupełniony."}</p><p>{profile.data?.work_environment}</p></>}
  </section></main>;
}
