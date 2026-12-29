// SC-005bb (#1091): candidate names that the plain "Imię Nazwisko" header line in lib/cv-bulk.ts does not cover.
// Shared by the browser bundle through lib/cv-bulk.ts: no server imports, no secrets, nothing is logged.
import { withoutMarkers } from './cv-normalize.ts';
export type PersonName = { first: string; last: string };

/** Lower case without diacritics: "ŁUKASZ" and "lukasz" are the same word. */
const fold = (value: string) => value.toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Common first names (Polish, Ukrainian and other frequent in Poland), lower case. Only a hint: a name outside the
 * list is still found through a label or a capitalised header line, and a CV with contact data but no name is held.
 * Names that are also months or everyday CV words (May, April, Will, Mark as a verb form) are left out on purpose. */
const FIRST_NAMES = new Set(`ada adam adela adelina adrian adrianna agata agnieszka albert aldona aleks aleksander aleksandra
alex alexander alexandra alicja alina amelia anastazja anastasiia anastasia andrii andriy andrzej andrew aneta angelika ania
aniela anita anna anne antoni antonina apolonia arkadiusz arleta artem artur arthur asia augustyn aurelia barbara bartek
bartłomiej bartlomiej bartosz basia beata benedykt bernadeta bernard blanka błażej blazej bogdan bogna bogumił bogumiła bogusław
boguslaw bogusława bohdan bolesław bolek borys bożena bozena bronisław bronisława cecylia celina cezary charles czesław czesława
damian daniel daniela danuta daria dariusz dawid david denis diana dmytro dominik dominika dorota edward edyta eliza elwira
elżbieta elzbieta emil emilia emily emma eryk eugeniusz ewa ewelina fabian felicja feliks filip franciszek franciszka gabriel
gabriela genowefa george gerard grażyna grazyna greta grzegorz gustaw halina hanna helena henryk henryka hubert ignacy iga igor
ihor ilona inga irena ireneusz irina iryna iwan ivan iwo iwona iza izabela izabella jacek jadwiga jagoda jakub james jan jana
janina janusz jarek jarosław jaroslaw jerzy jessica joanna john jola jolanta joseph józef jozef józefa judyta julia julian
julianna julita juliusz justyna kacper kaja kajetan kalina kamil kamila karina karol karolina kasia kasper katarzyna kateryna
kazimierz kazimiera kinga klara klaudia konrad kornelia krystian krystyna krzysztof ksenia kuba laura lech leon leonard leszek
lidia lilianna liliana linda lucjan lucyna ludwik ludwika luiza łucja lucja łukasz lukasz maciej magda magdalena maja maks
maksym maksymilian malwina małgorzata malgorzata marcel marcelina marcin marek margarita maria mariia marian marianna mariola
mariusz marlena marta martin martyna maryna marzanna marzena mateusz matylda max maya mia michael michalina michał michal
mieczysław mieczysława mikołaj mikolaj milena miłosz milosz mirosław miroslaw mirosława monika mykola nadia nadiia natalia
nataliia natasza nel nikodem nikola nikolai nina norbert oksana ola olaf oleg oleh oleksandr oleksandra oleksii olena olga olha
oliver oliwia oliwier oskar oscar otylia patrycja patrycjusz patryk paulina paweł pawel peter piotr przemek przemysław
przemyslaw radek radosław radoslaw rafał rafal regina renata robert roksana roman romuald rozalia ryszard sabina sandra
sara sarah sebastian serhii sergiusz sławomir slawomir sławomira sofia sofiia sonia stanisław stanislaw stanisława stefan
stefania steven svitlana sylwester sylwia szczepan szymon tadeusz tamara tatiana tatiana tatjana teodor teresa tetiana thomas tobiasz tomasz
tomek tymon tymoteusz urszula vasyl viktor viktoria viktoriia vladyslav volodymyr wacław waclaw waldemar walentyna walenty
wanda weronika wiesław wieslaw wiesława wiktor wiktoria wincenty wioletta wioleta violetta witold władysław wladyslaw
władysława włodzimierz wlodzimierz wojciech wojtek yana yaroslav yevhen yulia yuliia yurii zbigniew zdzisław zdzislaw zenon
zofia zosia zuzanna zygmunt żaneta alan bogdana bruno cyprian dagmara dorian edmund eleonora ernest eugenia florian
gracjan halyna honorata jędrzej larysa lena leokadia liudmyla ludmiła melania oliwer remigiusz rudolf ruslan seweryn svetlana
taras tytus valentyna`.split(/\s+/).map(fold));

const WORD = String.raw`\p{L}[\p{L}’']*(?:-\p{L}[\p{L}’']*)*`;
const ONLY_WORDS = new RegExp(`^${WORD}(?: ${WORD})*$`, 'u');
const LEADING_WORDS = new RegExp(`^${WORD}(?: ${WORD}){0,5}`, 'u');

// Labels. "Imię i nazwisko", "Imię / nazwisko", "Imię, nazwisko", "Imię (imiona) i nazwisko" are one label.
const AND = String.raw`(?: ?\([^()\n]{1,20}\))?(?: ?[,/&+\\-] ?| (?:i|oraz|and|та|і|и) | )`;
const FIRST = 'imi(?:ę|e|ona)(?: ?/ ?imi(?:ę|e|ona))?', LAST = 'nazwisk(?:o|a)';
const EN_FIRST = '(?:first |given |fore)?names?', EN_LAST = '(?:last |family |sur)names?';
const FULL_LABEL = `${FIRST}${AND}${LAST}|(?:(?:candidate|applicant)(?:[’']s)? )?full name|${EN_FIRST}${AND}${EN_LAST}|first and last name|(?:candidate|applicant)(?:[’']s)? name|name|ім[’']?я${AND}прізвище|имя${AND}фамилия`;
const REVERSED_LABEL = `${LAST}${AND}${FIRST}|${EN_LAST}${AND}${EN_FIRST}|прізвище${AND}ім[’']?я|фамилия${AND}имя`;
/** Titles of the personal data: "Dane personalne", "Informacje osobiste", "Podstawowe dane", "Dane osobowe i kontaktowe", "Personalia". */
const ABOUT = 'osobow[ea]|personaln[ea]|osobist[ea]|podstawow[ea]|identyfikacyjn[ea]|og[oó]ln[ea]';
const PERSONAL_DATA = `(?:moje )?(?:dane|informacje) (?:${ABOUT})(?: (?:i|oraz) (?:kontaktow[ea]|adresow[ea]|${ABOUT}))?|(?:${ABOUT}) (?:dane|informacje)|moje dane|(?:dane|informacje) o (?:kandydacie|kandydatce|aplikancie|aplikantce|sobie|mnie)|dane (?:kandydat|aplikant)(?:a|ki)|personalia|(?:personal|basic|general|candidate|applicant) (?:data|details|info|information|particulars)|особисті дані|персональні дані|личные данные|персональные данные`;
const WEAK_LABEL = `${PERSONAL_DATA}|kandydat(?:ka)?(?: ?/ ?(?:ka|kandydatka))?|aplikant(?:ka)?|candidate|applicant|curriculum vitae|cv|życiorys(?: zawodowy)?|zyciorys(?: zawodowy)?|resume`;
const FIRST_LABEL = `${FIRST}|first names?|given names?|forenames?`;
const LAST_LABEL = 'nazwisko|last name|surname|family name';
const label = (names: string) => new RegExp(`^(?:${names})(?![\\p{L}\\p{N}])(.*)$`, 'iu');
const LABELS = { reversed: label(REVERSED_LABEL), full: label(FULL_LABEL), weak: label(WEAK_LABEL), first: label(FIRST_LABEL), last: label(LAST_LABEL) };
const KINDS = ['reversed', 'full', 'weak', 'first', 'last'] as const;
// "Imię i nazwisko kandydata:" is the candidate; "Imię i nazwisko opiekuna:" is somebody else.
const OWN_WORD = /kandydat|aplik|uczestni|pracownik|wnioskodawc|zglaszaj|ubiega|candidate|applicant/;
const OWN_SUFFIX = new RegExp(String.raw`^ (?:kandydat|aplik|uczestni|pracownik|wnioskodawc|zgłaszaj)\p{L}*(?:/\p{L}+)?`, 'iu');
const OTHER_WORD = /ojc|matk|rodzic|opiekun|przelozon|referent|referencj|osoby|polecaj|kierownik|promotor|malzon|panienski|rodow/;
// Without a separator, consume only complete, explicit qualifier forms, never a surname merely containing a role stem.
const ROLE_QUALIFIER_WORD = /^(?:ojca|matki|rodzica|rodzicow|opiekuna|opiekunki|opiekunow|przelozonego|przelozonej|przelozonych|referenta|referentki|referentow|referencji|osoby|osob|polecajacego|polecajacej|polecajacych|kierownika|kierownikow|promotora|promotorki|promotorow|malzonka|malzonki|malzonkow|panienskie|panienskiego|rodowe|rodowego|kandydata|kandydatki|kandydatow|aplikanta|aplikantki|aplikantow|uczestnika|uczestniczki|uczestnikow|pracownika|pracownicy|pracownikow|wnioskodawcy|wnioskodawcow|zglaszajacego|zglaszajacej|ubiegajacego|ubiegajacej|candidate|applicant)$/;
/** "Name and address of employer", "Name and type of organisation": a field of a company, with or without a colon. */
const COMPANY_FIELD = new RegExp(String.raw`^ (?:(?:and|&) \p{L}+ )?of (?:the |your |current |previous )?(?:employer|company|firm|business|organi[sz]ation|institution|school|university)(?!\p{L})`, 'iu');
/** Labels of other fields: in a table they are headers, not values. */
const FIELD_LABEL = new RegExp(String.raw`^(?:tel|telefon|e-?mail|adres|data|miejsce|miejscowosc|wiek|obywatelstwo|stanowisko|phone|address|date|nationality|position|plec|pesel|miasto|kraj|wojewodztwo|narodowosc|zawod|numer|nr|kod|city|country)(?![\p{L}\p{N}])`, 'u');

const INTRO = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:nazywam się|nazywam sie|mam na imię|mam na imie|my name is)(?![\p{L}\p{N}])[ \t:]*([^\n]{0,120})`, 'giu');
// "Nazywam się Anna Testowa" alone in a line: the introduction is not a part of the name.
const INTRO_WORDS = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:nazywam się|nazywam sie|mam na imię|mam na imie|my name is)(?![\p{L}\p{N}])`, 'giu');
const MAIDEN = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:z domu|z d\.|de domo|née|[Dd]rugie imi[ęe]:?|[Mm]iddle name:?)[ \t]{1,3}(\p{Lu}[\p{L}’'-]*)`, 'gu');
// "Imię i nazwisko: nie podano" is an anonymous CV, not a name.
const WITHHELD = new RegExp(String.raw`^(?:nie (?:podano|podaję|podaje|dotyczy)|brak|ukryt[eoay]|anonim\p{L}*|do wiadomości|usunięt[eoay]|zanonimizowan[eoay]|poufne|n/a|not provided|hidden|confidential|anonymous|x{2,}|dane osobowe)(?![\p{L}\p{N}])`, 'iu');
// Words that end a name written without a comma ("Nazywam się Jan Przykładowy i mam 10 lat doświadczenia").
const STOP = new Set('i oraz a z ze w we na od do mam jestem and with from i\'m am ur tel telefon e-mail email mail adres data'.split(' '));
const PARTICLES = new Set('de da di du del dos la van von der den el al bin'.split(' '));

// Section headings, matched on folded text. A personal section still describes the candidate; the others end the header.
const heading = (names: string) => new RegExp(`^(?:(?:${names})(?![\\p{L}\\p{N}])|[\\p{L}]+ (?:${names}) ?:?$)`, 'u');
const REFERENCES = heading('referencj[ei]|references?|referees?|rekomendacj[ei]|recommendations?|osoby (?:polecajace|kontaktowe|do kontaktu)|osoba (?:polecajaca|do kontaktu)|opinie');
// "Osoba do kontaktu: Anna Testowa" names somebody else in this one line only.
const CONTACT_PERSON = /^osob[ay] (?:kontaktowe|kontaktowa|do kontaktu) ?: ?\S/;
const CANDIDATE_DATA = heading(PERSONAL_DATA.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
const PERSONAL = heading('dane kontaktowe|kontakt|contact|profil|profile|o mnie|about me|podsumowanie|summary|cel zawodowy|curriculum vitae|cv|zyciorys|resume');
const SECTION = heading(`doswiadczenie|doswiadczenia|umiejetnosci|kompetencje|kwalifikacje|wyksztalcenie|edukacja|kursy|szkolenia|certyfikaty|uprawnienia|jezyki(?: obce)?
|znajomosc jezykow|technologie|narzedzia|projekty|osiagniecia|zainteresowania|hobby|historia zatrudnienia|zatrudnienie|przebieg (?:kariery|pracy|zatrudnienia)|kariera|praca zawodowa
|praktyki|staze|wolontariat|publikacje|nagrody|skills?|experience|education|employment(?: history)?|work history|languages?|courses|training|certificates?|certifications?
|qualifications|projects?|achievements|interests|technologies|tools|volunteering|publications|awards`.replace(/\n/g, ''));

// Words that open the name of a place, an institution or a skill ("Hotel Maria", "Programowanie Julia"), folded.
const THING_WORDS = new Set(`hotel restauracja kawiarnia piekarnia cukiernia pizzeria pensjonat sklep salon apteka galeria studio
agencja przedszkole zlobek szkola liceum technikum gimnazjum uniwersytet akademia politechnika szpital przychodnia klinika
centrum instytut fundacja stowarzyszenie firma spolka osrodek muzeum teatr biblioteka parafia ulica aleja aleje osiedle rondo
programowanie jezyk jezyki szkolenie certyfikat projekt obsluga znajomosc analiza pakiet systemy bazy srodowisko framework
microsoft google excel office windows linux python adobe photoshop power university school college hospital restaurant shop
company institute foundation programming language course
grafika opieka szef szefowa mistrz brygadzista ochrona pomoc transport produkcja administracja ksiegowosc finanse prawo kosmetyczka fryzjerka sprzataczka krawcowa`.split(/\s+/));
/** Words of company names after a first name ("Maria Cosmetics"), folded. */
const FIRM_WORDS = new Set(`cosmetics fashion beauty travel consulting solutions logistics services group company academy trade store shop
ltd gmbh inc llc sp`.split(/\s+/));
const TOWNS = new Set(`zielona gora|jelenia gora|nowy sacz|nowy targ|nowa sol|nowa ruda|nowa huta|nowy dwor|ruda slaska|stalowa wola|biala podlaska|tarnowskie gory
|dabrowa gornicza|gorzow wielkopolski|ostrow wielkopolski|ostrow mazowiecka|piotrkow trybunalski|tomaszow mazowiecki|minsk mazowiecki|grodzisk mazowiecki
|starogard gdanski|pruszcz gdanski|stargard szczecinski|ostrowiec swietokrzyski|siemianowice slaskie|piekary slaskie|wodzislaw slaski|bielsko biala
|skarzysko kamienna|kedzierzyn kozle|bielsk podlaski|sokolow podlaski|radzyn podlaski|aleksandrow lodzki|konstantynow lodzki|krosno odrzanskie`.replace(/\n/g, '').split('|'));
const INSTITUTION = new RegExp(String.raw`(?<!\p{L})(?:uniwersytet|akademi|szko[lł]|liceum|technikum|gimnazjum|szpital|centrum|instytut|muzeum|teatr|fundacj|przedszkol|bibliotek|parafi|politechnik)`, 'iu');

const CAPITAL = new RegExp('^\\p{Lu}', 'u');
const LOWER = new RegExp('^\\p{Ll}', 'u');
const SPACED_LETTERS = new RegExp('^\\p{L}(?: +\\p{L}){4,}$', 'u');
const INITIAL_AND_SURNAME = new RegExp(String.raw`^(?:(?:\p{Lu}\. ?){1,3}\p{Lu}\p{L}[\p{L}-]*|\p{Lu}\p{L}[\p{L}-]* \p{Lu}\.)$`, 'u');
const CAPITAL_PAIR = new RegExp('(?<![\\p{L}\\p{N}-])(\\p{Lu}[\\p{L}-]*)[ \\t]+(?=(\\p{Lu}[\\p{L}-]*))', 'gu');
/** "CV Jan Przykładowy", "Imię Anna": the label is not a part of the name. */
export const LABEL_WORD = /^(?:cv|imię|imie|imiona|nazwisko|name|surname|życiorys|zyciorys|resume|kandydat|kandydatka|candidate)$/i;
const PAREN_SUFFIX = new RegExp(String.raw`^ ?\([\p{Ll} /]{0,30}\)`, 'u');
const LOWER_QUALIFIER = new RegExp(String.raw`^[\p{Ll}\s/().’'-]+$`, 'u');
const CELL = new RegExp(String.raw`[\p{L}\p{M} ’'\-–—]+`, 'gu');
const AFTER_ABBREVIATION = new RegExp(String.raw`(?<![\p{L}\p{N}])(?!(?:ul|al|os|pl|im|św|woj|pow|gm|ds)\.)\p{L}{1,12}\. ?(\p{Lu}[\p{L}-]+) (\p{Lu}[\p{L}-]+)$`, 'u');
const NOT_WORD = new RegExp("[^\\p{L}\\p{M}’'-]+", 'u');
const ANY_LETTER = new RegExp('\\p{L}', 'u');
const COMMA_NAME = new RegExp(`^(${WORD}) ?, ?(${WORD})$`, 'u');
const isParticle = (word: string) => PARTICLES.has(word.toLowerCase());
const capital = (word: string) => CAPITAL.test(word);
const isFirstName = (word: string) => fold(word).split('-').some(part => FIRST_NAMES.has(part));
/** "Jana", "Stanisława", "Aleksandra": also the genitive of a man's name, as in names of streets and schools. */
const isGenitive = (word: string) => { const w = fold(word); return w === 'aleksandra' || w === 'pawla' || (w.endsWith('a') && FIRST_NAMES.has(w.slice(0, -1))); };
const titleCase = (word: string) => isParticle(word) ? word.toLowerCase()
  : word.split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()).join('-');
const clean = (value: string) => value.replace(/^[\s:.…=*>\-–—|•·_/()[\]]+/, '').replace(/\s+/g, ' ').trim();

const NUMBERING = /^\s*(?:\(?(?:\d{1,2}|[ivx]{1,4}|[a-z](?=\)))[.)]\s*){1,3}/i;
/** "Pan-Nowak" is a surname; "mgr-inż." is not. */
const DEGREE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:(?<!\p{L}-)|(?<=(?:mgr|dr)-))(?:(?:mgr|inż|inz|dr|hab|prof|lic|lek|mec|adw|pan|pani|mr|mrs|miss|phd|msc|bsc|mba)(?![\p{L}\p{N}]|-(?!in[żz])\p{L})\.?|(?:n\. ?(?:o )?(?:med|zdr|farm|hum|tech|ekon|prawn|roln|wet|społ)|ms|med|dent|arch|ks|eng|ph\.d|r\.pr)\.)`, 'giu');
const INITIAL = new RegExp(String.raw`(?<![\p{L}\p{N}.])\p{Lu}\.(?=\s?\p{Lu}\p{L})`, 'gu');
const NICKNAME = new RegExp(String.raw`\((\p{Lu}\p{Ll}{1,30})\)`, 'gu');
const NEXT_CAPITAL = new RegExp('^\\s+\\p{Lu}', 'u');
const DEGREE_WORDS = new Set('mgr inz dr hab prof lic lek mec adw pan pani mr mrs miss phd msc bsc mba med ks eng arch'.split(' '));
/** Not a degree after a name: "Jan Kowalski Pan", "Anna Nowak Lek" (without a full stop). */
const TITLE_SURNAME = /^(?:pan|pani|lek|mr|mrs|miss)$/;
const ACRONYM = /^(?:MBA|PhD|MSc|BSc|PHD|MSC|BSC)$/;
const LAST_TOKEN = new RegExp(`^([^\\p{L}]*)(\\p{L}\\.|${WORD})$`, 'u');
const isInitial = (word: string) => word.length < 3 && (word.length === 1 || word.endsWith('.'));
/** The words of a name that stand directly before this place: "Jan Maria" and "Jan M." before "Pan". */
function nameBefore(line: string, at: number): string[] {
  let start = false;
  const list: string[] = [], before = line.slice(Math.max(0, at - 120), at);
  if (!/[ \t]$/.test(before)) return list;
  const tokens = before.trim().split(/[ \t]+/);
  for (let index = tokens.length - 1; index >= 0 && list.length < 6; index--) {
    const [, mark, word] = tokens[index].match(LAST_TOKEN) ?? [];
    // "Imię i nazwisko: jan pan"
    if (!word) { start = !ANY_LETTER.test(tokens[index].slice(-1)); break; }
    if ( DEGREE_WORDS.has(fold(word)) || LABEL_WORD.test(word) || STOP.has(word.toLowerCase()) && word.length > 1) break;
    // "jan pan" and "Jan Pan", but not "ma na imię Jan Pan".
    if (list.length && capital(word) !== capital(list[0])) break;
    list.unshift(word);
    if (mark || index === 0) { start = true; break; }
  }
  // In the middle of a line words in small letters count only from the first name on: "nazywam się jan brajan pan".
  const from = list.length && !capital(list[0]) ? list.findIndex(word => isInitial(word) || isFirstName(word)) : 0;
  return from < 0 ? (start && list.length < 4 ? list : []) : list.slice(from);
}
/** A word that is also a degree or a form of address, after the words of a name: "surname" ("Jan Maria Pan"), "title"
 * ("Jan Kowalski MBA") or "unsure" ("Jan Brajan Mgr", when it may be either). */
function titleAfter(word: string, run: string[], after: string): 'surname' | 'title' | 'unsure' {
  const bare = word.replace(/\.$/, ''), f = fold(bare), given = run.filter(part => !isInitial(part)), dotted = word !== bare;
  const small = !run.some(capital);
  if (!run.length || (!capital(bare) && !small) || (ACRONYM.test(bare) && !small && given.some(part => part !== part.toUpperCase()))) return 'title';
  // "Anna Nowak lek. med.", "Jan Kowalski mgr inż."
  if (DEGREE_WORDS.has(fold(after.match(NEXT_WORD_ANY)?.[1] ?? ''))) return 'title';
  const allFirst = given.every(isFirstName), sentence = dotted && (!after.trim() || SENTENCE_AFTER.test(after));
  if (dotted && !sentence && !(f === 'pan' && allFirst)) return 'title';
  const follows = !dotted && NEXT_CAPITAL.test(after);
  if (allFirst && (given.length || !follows)) return 'surname';
  if (follows) return 'title';
  if (TITLE_SURNAME.test(f) || (!small && given.length < 2)) return 'surname';
  return given.some(looksLikeSurname) ? 'title' : 'unsure';
}
const NEXT_WORD_ANY = new RegExp(`^[ .]*(${WORD})`, 'u');
const SENTENCE_AFTER = new RegExp(String.raw`^\s+\p{Lu}[\p{L}]*\s+[\p{L}\d]`, 'u');
/** "Jan Pan", "Jan Maria Pan", "Anna Lek": after first names these are a surname. "Pan Jan" and "Jan Przykładowy MBA" are not. */
const isSurnameAt = (word: string, at: number, line: string) => titleAfter(word, nameBefore(line, at), line.slice(at + word.length, at + word.length + 80)) === 'surname';
/** True when a word that is also a degree stays in the text next to a name that is being removed and may be its surname:
 * "Jan Brajan Mgr", "Jan Maria" above "Pan", "Pan Jan Maria". `email`: jan.dr@ says that "Dr" is the surname. */
export function leavesTitleSurname(text: string, removed: string[], email: string | null, isPlainWord: (word: string) => boolean): boolean {
  const gone = new Set(removed.flatMap(part => fold(part).split(/[ -]/)));
  const local = new Set(fold(email?.split('@')[0] ?? '').split(/[^a-z]+/));
  const isGone = (word: string) => isInitial(word) || fold(word).split('-').every(part => gone.has(part));
  // "nazywam się brajan maria piotr pan i szukam pracy"; dozens of introductions are a crafted file.
  for (const match of Array.from(text.matchAll(INTRO))) {
    const list = clean(match[1]).split(' ').slice(0, 7), at = list.findIndex(word => DEGREE_WORDS.has(fold(word)));
    if (at > 0 && isGone(list[0]) && !gone.has(fold(list[at])) && !list.slice(0, at).some(word => STOP.has(word) || !ONLY_WORDS.test(word))
      && titleAfter(list[at], list.slice(0, at), ` ${list.slice(at + 1).join(' ')}`) !== 'title') return true;
  }
  const lines = text.split('\n').filter(line => line.trim());
  return lines.some((line, index) => {
    if (line.length > 2000) line = line.slice(0, 2000);
    for (const match of Array.from(line.matchAll(DEGREE))) {
      const word = match[0], bare = word.replace(/\.$/, ''), at = match.index, after = line.slice(at + word.length);
      if (gone.has(fold(bare)) || !DEGREE_WORDS.has(fold(bare))) continue;
      const run = nameBefore(line, at);
      if (run.length) {
        if (run.every(isGone) && (titleAfter(word, run, after) !== 'title' || (run.length > 1 && local.has(fold(bare)) && !run.some(part => part.length > 2 && !isFirstName(part) && local.has(fold(part)))))) return true;
        continue;
      }
      // Alone in its line, below or above the first names.
      if (word === bare && fold(clean(line)) === fold(bare)) {
        const above = nameValue(lines[index - 1] ?? '').split(' ').filter(Boolean), below = nameValue(lines[index + 1] ?? '').split(' ').filter(Boolean);
        // "Brajan" and "Pan" at the top: an unknown name on two lines.
        if (index === 1 && above.length === 1 && ONLY_WORDS.test(above[0]) && !isPlainWord(above[0]) && !isHeading(above[0]) && !isThing(above[0]) && !LABEL_WORD.test(above[0])) return true;
        if (above.length && above.length < 7 && above.every(isGone) && titleAfter(bare, above, '') !== 'title') return true;
        if (TITLE_SURNAME.test(fold(bare)) && below.length && below.length < 7 && below.every(part => isGone(part) && (isInitial(part) || isFirstName(part)))) return true;
        continue;
      }
      // "Pan Jan Maria": first names only, so either the surname stands first or it is missing.
      const rest = after.trim().split(/[ \t]+/);
      if (TITLE_SURNAME.test(fold(bare)) && rest[0] && word === bare && rest.length < 6 && rest.every(part => isInitial(part) || (ONLY_WORDS.test(part) && isGone(part) && isFirstName(part)))
        && (capital(bare) || !rest.some(capital))) return true;
    }
    return false;
  });
}
/** A line without its numbering, degrees, forms of address, initials and quotes: "1. mgr inż. Jan M. Przykładowy" -> "Jan Przykładowy". */
export const withoutDegrees = (line: string) => line.replace(NUMBERING, '')
  .replace(DEGREE, (word: string, at: number, all: string) => isSurnameAt(word, at, all) ? word : ' ').replace(INITIAL, ' ')
  .replace(/["„”“«»_]/g, ' ').replace(NICKNAME, ' $1 ');
const nameValue = (value: string) => clean(withoutDegrees(clean(value)));

// Patrons of streets, schools and hospitals: "ul. Jana Pawła II", "im. ks. Stanisława Staszica".
const PATRON = new RegExp(String.raw`(?<![\p{L}\p{N}])((?:ul|al|im|os|pl|św|sw|ulic[ay]|alej[ae]|alei|imienia|osiedl[eu]|placu?|rond[oa]|skwer|bulwar)(?:\.\s?|\s)(?:(?:św|sw|gen|ks|kard|bp|abp|płk|marsz|hetm|kpt|mjr|por|dr|prof|króla|generała|księdza|papieża|świętego)(?:\.\s?|\s)){0,3})(${WORD}(?: ${WORD}){0,4})`, 'giu');
const POPE = new RegExp(String.raw`(?<!\p{L})Jana Paw[łl]a(?: II)?(?!\p{L})`, 'giu');
/** Only the genitive ("Jana Testowego") is skipped: "ul. Polna Jan Przykładowy" still holds a name. */
const withoutPatrons = (text: string) => text.replace(POPE, '#').replace(PATRON, (all, marker: string, rest: string) => {
  const list = rest.split(' ');
  let end = 0;
  while (end < list.length && isGenitive(list[end])) end++;
  return end ? `${marker}# ${list.slice(end + 1).join(' ')}` : all;
});

const isHeading = (line: string) => { const f = fold(nameValue(line)); return [REFERENCES, CANDIDATE_DATA, PERSONAL, SECTION].some(kind => kind.test(f)); };
type Section = 'candidate' | 'references' | 'other';
/** The section that starts in this line, or the current one. Contact data under "Referencje" belongs to the referee. */
function sectionAt(line: string, current: Section): Section {
  const f = fold(nameValue(line.slice(0, 200)));
  if (CONTACT_PERSON.test(f)) return current;
  if (REFERENCES.test(f)) return 'references';
  if (CANDIDATE_DATA.test(f)) return 'candidate';
  if (PERSONAL.test(f)) return current === 'references' ? current : 'candidate';
  return SECTION.test(f) ? 'other' : current;
}

/** The top 15 lines divided at the section headings: `head` describes the candidate, `later` may name anything,
 * `references` names other people. */
export function splitHeader(text: string) {
  const parts: Record<Section, string[]> = { candidate: [], other: [], references: [] };
  let section: Section = 'candidate', ended = false;
  for (const line of text.split('\n').filter(value => value.trim()).slice(0, 15)) {
    section = sectionAt(line, section);
    // Once another section has begun, "Kontakt" or "Profil" does not make the text a header again.
    if (section !== 'candidate') ended = true;
    else if (ended && !CANDIDATE_DATA.test(fold(nameValue(line)))) section = 'other';
    parts[CONTACT_PERSON.test(fold(nameValue(line))) ? 'references' : section].push(line);
  }
  return { head: parts.candidate.join('\n'), later: parts.other.join('\n'), references: parts.references.join('\n') };
}

/** A line that names a town, an institution or a skill, not a person. */
export const isThing = (line: string) => { const f = fold(line).replace(/-/g, ' '); return THING_WORDS.has(f.split(' ')[0]) || TOWNS.has(f) || f.split(' ').some(word => FIRM_WORDS.has(word)); };

function words(value: string) {
  const found = nameValue(value).match(LEADING_WORDS)?.[0].split(' ') ?? [];
  const stop = found.findIndex(word => STOP.has(word.toLowerCase()));
  return stop < 0 ? found : found.slice(0, stop);
}
/** Endings of Polish surnames: "Kowalski Jan" is a surname and a first name, whatever the label says. */
const looksLikeSurname = (word: string) => /(?:sk|ck|dzk)[iay]$|(?:wicz|czyk|czak|cik|enko|owa|ak|ek|uk)$/.test(fold(word));
/** The order is kept as written ("Jean Martin", where only the surname is a known first name) unless the first word reads like
 * a surname ("Kowalski Jan", "van der Testowa Anna"). */
const person = (found: string[], reversed = false): PersonName | null => {
  if (found.length < 2) return null;
  // An explicit surname-first label decides the order of two words, even when only the surname is a known first name.
  if (reversed && found.length === 2) return { first: titleCase(found[1]), last: titleCase(found[0]) };
  const known1 = isFirstName(found[0]), known2 = isFirstName(found[found.length - 1]);
  const surnameFirst = reversed ? !(known1 && !known2) : !known1 && known2 && (isParticle(found[0]) || looksLikeSurname(found[0]));
  // "van der Testowa Anna", "Testowa Przykładowa Anna": everything before the first name is the surname.
  const start = found.findIndex(word => !isParticle(word)) + 1;
  const known = found.findIndex((word, index) => index >= start && isFirstName(word));
  const surname = !surnameFirst ? 0 : known < 0 ? start : known;
  const ordered = [...found.slice(surname), ...found.slice(0, surname)].map(titleCase);
  return { first: ordered[0], last: ordered.slice(1).join(' ') };
};

/** "Jan Przykładowy programista Java": the job title after the name is not a part of it. A capitalised job word that ends
 * the value stays, because it may be the surname ("Jan Maria Kucharz"). */
function withoutTitle(found: string[], isPlainWord: (word: string) => boolean) {
  const end = found.findIndex((word, index) => index >= 2 && (isPlainWord(word)
    ? !(capital(word) && index === found.length - 1)
    : !capital(word) && !PARTICLES.has(word) && capital(found[0]) && capital(found[1])));
  return end < 0 ? found : found.slice(0, end);
}
/** The order confirmed by the e-mail address: "j.martin@" with "Jean Martin", "a.zajac@" or "anna.zajac@" with "Zając Anna". */
export function orderByEmail(name: PersonName, email: string | null): PersonName {
  const first = fold(name.first), last = fold(name.last);
  if (!email || last.includes(' ') || (isFirstName(first) && (looksLikeSurname(last) || !isFirstName(last)))) return name;
  const local = fold(email.split('@')[0]).replace(/\d+$/, '').replace(/[._-]+/g, '.');
  const initial = (given: string, surname: string) => [`${given[0]}.${surname}`, `${given[0]}${surname}`, `${surname}.${given[0]}`, `${surname}${given[0]}`].includes(local);
  const turned = !initial(first, last) && (initial(last, first) || (local === `${last}.${first}` && isFirstName(last) && !isFirstName(first)));
  return turned ? { first: name.last, last: name.first } : name;
}
/** Same person written in any order. */
export const sameName = (a: PersonName, b: PersonName) => {
  const key = (name: PersonName) => `${name.first} ${name.last}`.toLowerCase().split(' ').sort().join(' ');
  return key(a) === key(b);
};

/** A word with a hyphen at the end of the line, the first word of the next line and the rest of that line. */
const BROKEN_SURNAME = new RegExp(String.raw`(?<![\p{L}-]|[-–—] )(\p{L}[\p{L}’']{1,60}) ?[-–—][ \t]*\n\s{0,20}(\p{L}[\p{L}’']{1,60})([^\n]{0,200})`, 'gu');

/** The text with a surname broken at a hyphen put back in one line: "Testowa-" and "Przykładowa" below it. Only for finding
 * names: the CV itself keeps its lines, so `halvesOf` gives the two halves of a found name to search for. */
export function joinBrokenSurnames(source: string, isPlainWord: (word: string) => boolean) {
  const halves = new Map<string, string[]>();
  const text = source.replace(BROKEN_SURNAME, (all, before: string, after: string, rest: string) => {
    if (isPlainWord(after) || isHeading(after + rest) || LABEL_WORD.test(after) || FIELD_LABEL.test(fold(after)) || /^\s*:/.test(rest)) return all;
    halves.set(fold(`${before}-${after}`), [before, after]);
    return `${before}-${after}${rest}`;
  });
  return { text, halvesOf: (parts: string[]) => parts.flatMap(part => halves.get(fold(part)) ?? []) };
}

/** The second part of a surname written with spaces around the hyphen: "Anna Testowa - Przykładowa". */
const SPACED_SURNAME = new RegExp(String.raw`\p{L}(?: [-–—] ?|[-–—] )(\p{Lu}[\p{L}’']*)(?=\s*(?:$|[,|;(\t]))`, 'u');
const spacedSurname = (value: string, isPlainWord: (word: string) => boolean) => {
  const part = value.slice(0, 200).match(SPACED_SURNAME)?.[1];
  return part && !isPlainWord(part) ? [part] : [];
};

/** One name label: what stands next to it and what follows. */
type Label = {
  kind: typeof KINDS[number]; part: string; own: boolean; separated: boolean; section: Section;
  value: string;
  /** Line index in the nonempty lines, for associating a role with its continuation. */
  valueLine: number;
  /** The value stands below the label, or in the next cell, not directly after it. */
  nextLine: boolean;
  /** The cells or the lines after the value. */
  after: string[]; inRow: boolean;
};

// "Imię: Anna Nazwisko: Testowa" on one line is two cells.
const cellsOf = (line: string) => line.slice(0, 2000).replace(/(:[^:|]{1,60}?) +(?=(?:imię|imie|nazwisko|first name|last name|surname) ?:)/gi, '$1\t').split(/[|•·;\t]/);
const labelOf = (part: string) => KINDS.find(key => LABELS[key].test(part));
const isLabel = (part: string) => !!labelOf(part) || FIELD_LABEL.test(fold(part));

/** Every name label in the text, with its value. */
function labelsIn(text: string): Label[] {
  const found: Label[] = [];
  let section: Section = 'candidate';
  const lines = text.split('\n').filter(line => line.trim());
  const rows: string[][] = [];
  const rowAt = (index: number) => rows[index] ??= cellsOf(lines[index]);
  for (let index = 0; index < lines.length; index++) {
    section = sectionAt(lines[index], section);
    // Table rows and one-line headers: every cell may start with its own label.
    const cells = rowAt(index);
    for (let column = 0; column < cells.length; column++) {
      const part = clean(cells[column].replace(NUMBERING, ''));
      let kind = part ? labelOf(part) : undefined;
      if (!kind) continue;
      let rest = part.match(LABELS[kind])![1].replace(PAREN_SUFFIX, suffix =>
        OTHER_WORD.test(fold(suffix)) ? ' ' + suffix.replace(/[()]/g, '').trim() : '');
      if (kind === 'full' && COMPANY_FIELD.test(rest)) continue;
      let own = true;
      const colon = rest.slice(0, 45).search(/[:=]| [-–—] /);
      const qualifier = colon > 0 ? rest.slice(0, colon).trim() : '';
      const folded = fold(qualifier);
      if (qualifier && kind !== 'weak' && !qualifier.split(' ').some(isFirstName)
        && (OWN_WORD.test(folded) || OTHER_WORD.test(folded) || (LOWER_QUALIFIER.test(qualifier) && qualifier.split(' ').length <= 4))) {
        // "Name of company: ..." is not about a person.
        if (/^of /.test(folded) && !OWN_WORD.test(folded)) continue;
        // A third-party role belongs to the other person even when it mentions the candidate (e.g. "opiekuna kandydata").
        own = OWN_WORD.test(folded) && !OTHER_WORD.test(folded);
        // Another way to write "Imię i nazwisko".
        if (kind === 'first' && folded.includes('nazwisk')) { kind = 'full'; own = !OTHER_WORD.test(folded); }
        rest = rest.slice(colon);
      } else {
        // Without a colon, only a bounded prefix of role words may qualify a name label.
        const prefix = rest.trimStart().split(' ').slice(0, 4);
        const roles = prefix.findIndex(word => !ROLE_QUALIFIER_WORD.test(fold(word)));
        const qualifier = prefix.slice(0, roles < 0 ? prefix.length : roles);
        if (kind !== 'weak' && qualifier.length && OTHER_WORD.test(fold(qualifier.join(' ')))) {
          own = false;
          rest = rest.trimStart().slice(qualifier.join(' ').length);
        } else rest = rest.replace(OWN_SUFFIX, '');
      }
      const separated = /^\s*[:=*.…\-–—]/.test(rest);
      // A table: the value is the next cell, or the same column of the next rows.
      const right = cells.slice(column + 1, column + 6).map(clean).filter(Boolean);
      const value = clean(rest);
      const nextLine = !value, beside = nextLine && right.length > 0 && !isLabel(right[0]);
      // The same column of the next rows. With the label beside the value, the first column holds the next label.
      const below = lines.slice(index + 1, index + 6).map((line, offset) => {
        const row = rowAt(index + 1 + offset);
        return cells.length < 2 || row.length < 2 ? line : beside ? row[0].trim() || row[column + 1] : row[column] ?? '';
      });
      const next = beside ? right.slice(1) : right;
      const inRow = next.length > 0 && !isLabel(next[0]) && (beside || !nextLine);
      const list = beside ? [right[0], ...(inRow ? next : below)] : inRow ? next : nextLine || !right.length ? below : [];
      const after = nextLine ? list.slice(1) : list;
      found.push({ kind, part, own, separated, section, value: nextLine ? clean(list[0] ?? '') : value, valueLine: nextLine && !beside ? index + 1 : index, nextLine, after, inRow });
    }
  }
  return found;
}

type Labelled = {
  /** Names of the candidate: labelled in the header or in the personal data. */
  own: PersonName[];
  /** Names labelled in another section; they are removed, but they may belong to somebody else. */
  others: PersonName[];
  /** The part of `others` that may be the candidate when nothing else is known (not from the references). */
  uncertain: PersonName[];
  parts: string[];
  /** Something that may be the candidate's name was read, but not as a first name and a surname. */
  nameless: boolean;
};

/** The same for a name with an unknown first name, also when the surname is broken at the end of the line. */
export const restOfSurname = (head: string, name: PersonName, isPlainWord: (word: string) => boolean) => {
  const last = fold(name.last.split(' ').pop() ?? '');
  const lines = head.split('\n').map(line => withoutDegrees(line).trim());
  return lines.flatMap((line, index) => {
    if (!fold(line).includes(last)) return [];
    const next = /-$/.test(line) ? (lines[index + 1] ?? '') : '';
    return [...spacedSurname(line, isPlainWord), ...(ONLY_WORDS.test(next) && !next.includes(' ') ? [next] : [])];
  });
};

/** Names given next to a label or an introduction, anywhere in the text. */
export function labelledNames(text: string, isPlainWord: (word: string) => boolean): Labelled {
  const result: Labelled = { own: [], others: [], uncertain: [], parts: [], nameless: false };
  let first: string[] = [], last: string[] = [];
  const add = (name: PersonName, own: boolean, where: Section) => {
    if (own && where === 'candidate') { result.own.push(name); return; }
    result.others.push(name);
    if (own && where === 'other') result.uncertain.push(name);
  };
  for (const { kind, part, own, separated, section, nextLine, value: raw } of labelsIn(text)) {
    // "Nazwisko: Pan" is a surname, not a form of address.
    let value = kind === 'last' && DEGREE_WORDS.has(fold(clean(raw))) ? clean(raw) : nameValue(raw);
    if (!value || WITHHELD.test(value)) continue;
    // "Testowa, Anna"
    const comma = value.match(COMMA_NAME);
    if (comma && kind !== 'first' && kind !== 'last' && (kind === 'reversed' || isFirstName(comma[1]) || isFirstName(comma[2]))) value = `${comma[1]} ${comma[2]}`;
    const found = kind === 'last' && DEGREE_WORDS.has(fold(value)) ? [value] : withoutTitle(words(value), isPlainWord);
    const known = found.some(isFirstName);
    const looksLikeName = found.length > 0 && !found.every(isPlainWord) && (known || found.every(word => capital(word) || PARTICLES.has(word)));
    if (kind === 'weak' || nextLine || !separated || !own) {
      // A section title, a sentence or the next line: it counts only when it looks like a name.
      // "CV Jan Przykładowy" is a name; "Kandydat Java Developer" and "Imię ojca" are not.
      const complete = kind === 'first' || kind === 'last' ? found.length === 1 || (kind === 'last' && own && nextLine && looksLikeName && found.length <= 3 && !found.some(isPlainWord) && !isThing(value) && !isHeading(value)) : found.length >= 2;
      if (!complete || (nextLine && !ONLY_WORDS.test(value) && !known)) continue;
      if (nextLine && (isLabel(value) || isThing(value) || isHeading(value))) continue;
      if (kind === 'weak' && !known) {
        // "Kandydat: Xymena Qwerty": unknown words count only as a whole short value without job or section words.
        if (!ONLY_WORDS.test(value) || found.length > 4 || found.length < words(value).length || words(value).length < value.split(' ').length || found.some(isPlainWord)) continue;
        if (isThing(value) || isHeading(value)) continue;
        if (!looksLikeName) { if (separated || nextLine || (found.length === 2 && /^(?:cv|curriculum|życiorys|zyciorys|resume)/i.test(part))) { result.parts.push(...found); result.nameless = true; } continue; }
      } else if (!looksLikeName && !(own && nextLine && (kind === 'full' || kind === 'reversed') && found.length <= 4 && !found.some(isPlainWord) && !isHeading(value))) continue;
    }
    if (kind !== 'weak') result.parts.push(...spacedSurname(value, isPlainWord));
    if (kind === 'first' || kind === 'last') {
      if (own && section === 'candidate') { if (kind === 'first') first = found; else last = found; }
    } else {
      const name = person(found, kind === 'reversed');
      if (name) add(name, own, section);
      else if (kind !== 'weak') result.parts.push(...found);
      continue;
    }
    result.parts.push(...found);
  }
  // Separate fields already say which part is which: no guessing of the order ("Imię: Jean", "Nazwisko: Martin").
  if (first.length && last.length) result.own.push({ first: first.map(titleCase).join(' '), last: last.map(titleCase).join(' ') });
  else if (first.length || last.length) result.nameless = true;
  for (const match of Array.from(text.matchAll(INTRO))) {
    const value = nameValue(match[1]);
    if (WITHHELD.test(value)) continue;
    let found = words(value);
    // Capitalised words belong to the name; in small letters only the first two do.
    const capitals = found.findIndex(word => !capital(word) && !PARTICLES.has(word));
    found = capitals < 0 ? found : capitals > 0 ? found.slice(0, capitals) : found.slice(0, 2);
    const name = person(found);
    if (name) result.own.push(name); else result.parts.push(...found);
  }
  for (const match of Array.from(text.matchAll(MAIDEN))) result.parts.push(match[1]);
  return result;
}

/** Towns that often stand right after the name; everything else in one unknown word may be a surname. */
const CITIES = new Set(`warszawa krakow lodz wroclaw poznan gdansk gdynia sopot szczecin bydgoszcz lublin bialystok katowice czestochowa radom
torun kielce rzeszow gliwice zabrze olsztyn opole bytom tychy plock elblag koszalin legnica tarnow kalisz polska poland`.split(/\s+/));
/** Job titles of one word that the job words in lib/cv-bulk.ts do not have (there they would change what counts as a headline). */
const TITLES = new Set(`hydraulik murarz tynkarz dekarz malarz stolarz lakiernik tokarz frezer operator informatyk mechatronik automatyk elektronik
geodeta sekretarka kasjer kasjerka piekarz cukiernik barman barmanka fryzjer kosmetolog ratownik farmaceuta psycholog trener trenerka tlumacz
tlumaczka dziennikarz redaktor listonosz kurier ochroniarz pomocnik driver waiter waitress cook welder electrician cleaner nauczycielka ekonomista`.split(/\s+/));
/** The last word of an English job title ("Truck Driver"). */
const ENGLISH_TITLE = /^(?:worker|guard|technician|mechanic|painter|carpenter|builder|baker|plumber|teacher|clerk|agent|packer|picker|loader|driver|helper|labourer|laborer|caregiver|seller|receptionist|cook|welder|electrician|cleaner|waiter|waitress|nurse|developer|engineer|manager|specialist|analyst|consultant|assistant|director|accountant|coordinator|architect|tester|administrator|operator|leader|designer|recruiter|scientist|officer|representative)$/;
/** Polish job words that are also surnames ("Kucharz", "Kowal"), not other words of a job title ("sprzedaży", "biuro"). */
const JOB_SURNAME = /(?:arz|acz|ist[ay]|yst[ay]|iec|nik|ik|or|er|wca|ant|rka|nka)$/;
const ADJECTIVE = /(?:on[ya]|an[ya]|ac[ya]|ow[ya]|dy|szy|sza)$/;
const DATA = new RegExp(String.raw`\S*@\S*|(?:https?:|www\.)\S*`, 'gi');
const PIECES = new RegExp(String.raw`[^\p{L}\p{M} .’'-]+|\.(?= |$)| [-–—]+ ?`, 'u');
const NEXT_SENTENCE = new RegExp(String.raw`^\s+\p{Lu}\p{Ll}*\s+[\p{Ll}\d]`, 'u');
const NEXT_WORD = new RegExp(`^[ ,/(]*(${WORD})\\.?`, 'u');
const ANY_WORD = new RegExp(WORD, 'gu');
const SENTENCE_WORD = /(?:[aoę]ne|rte|ęte|nie|ych|ego|ują|uje|ada)$/i;
const HYPHEN_TAIL = /[-–—]\s*$/;
const ATTACHED = /^\s*[-–—][^\s\-–—]/;
const HYPHEN_START = /^\s*[-–—]/;
const ADDRESS = /(?:[ ,]ul\.|\d{2}-\d{3})/i;
const STREET = /^(?:ul|al|os|pl)\. ?/i;
const HYPHEN_END = /^\s*[-–—]+\s*$/;

/** The one rule after a name label or an introduction: the value must be a whole name that is being removed. True when it is
 * not, or when the name may go on in the next line; the file is then held. A label may also stand before something that is
 * clearly not a name ("CV: Python Developer", "Dane osobowe" above "Telefon: ...", an empty field).
 * Trade-off: below a whole name one job word ("Kucharz") or a line of several words ("Truck Driver") is read as the next
 * piece of information, but a single unknown word ("Nowak") holds the file. */
export function labelHoldsName(text: string, removed: string[], isPlainWord: (word: string) => boolean): boolean {
  const gone = new Set(removed.flatMap(name => name.toLowerCase().split(' ')));
  const isGone = (word: string) => gone.has(word.toLowerCase()) || word.toLowerCase().split('-').every(part => gone.has(part));
  const explained = (word: string) => { const f = fold(word); return isPlainWord(word) || STOP.has(f) || THING_WORDS.has(f) || FIRM_WORDS.has(f) || CITIES.has(f) || TITLES.has(f) || isHeading(word) || /^(?:europass|mezczyzna|kobieta)$/.test(f); };
  const unknown = (word: string) => !isGone(word) && !isParticle(word) && !explained(word);
  const piecesOf = (value: string) => value.slice(0, 300).replace(DATA, ',').split(PIECES).flatMap(piece => {
    const pieces: string[][] = [[]];
    for (const word of piece.split(' ').map(part => part.replace(/^[-’'.]+|[-’'.]+$/g, '')).filter(Boolean)) { if (STOP.has(word.toLowerCase())) pieces.push([]); else pieces[pieces.length - 1].push(word); }
    return pieces;
  }).filter(piece => piece.length);
  /** Two unknown words side by side, or a short piece of unknown words in small letters. */
  const pairIn = (list: string[]) => {
    const words = list.filter(word => !isParticle(word));
    if (TOWNS.has(fold(words.join(' ')))) return false;
    return words.some((word, index) => index > 0 && unknown(word) && unknown(words[index - 1]) && capital(word) && capital(words[index - 1]))
      || (words.length > 1 && words.length < 4 && words.every(unknown)) || (words.length === 2 && words.some(isFirstName) && words.some(unknown));
  };
  /** This line says something else: a heading, another field, contact data, a date or nothing. */
  const otherField = (line: string) => !line || isLabel(line) || isHeading(line) || WITHHELD.test(line) || FIELD_LABEL.test(fold(line)) || !ANY_LETTER.test(line.charAt(0))
    || /^[^:\n]{1,40}:/.test(line) || STREET.test(line) || /^\S*@/.test(line);
  /** The line below a name starts with a hyphen: the rest of the surname ("-Nowak"), not an item of a list ("- Excel", "- Księgowa",
   * or two items written the same way, "-Komunikatywność" and "-Punktualność") and not a framed job title ("– Kierowca –"). */
  const isBroken = (line: string, following = '') => {
    const list = piecesOf(nameValue(line))[0] ?? [];
    if (list.length !== 1) return false;
    const attached = ATTACHED.test(line), item = attached ? ATTACHED.test(following) : HYPHEN_START.test(following);
    if (item || (HYPHEN_TAIL.test(line) && explained(list[0]))) return false;
    return isGone(list[0]) || (unknown(list[0]) && (attached || capital(list[0]))) || (attached && (isPlainWord(list[0]) || TITLES.has(fold(list[0]))));
  };
  const labels = labelsIn(text);
  const hasSurname = labels.some(label => label.kind === 'last' && label.own);
  const hasFirstName = labels.some(label => label.kind === 'first' && label.own && isGone(label.value.split(' ')[0]));
  const holds = ({ kind, part, separated, value, nextLine, after, inRow }: Pick<Label, 'kind' | 'part' | 'separated' | 'value' | 'nextLine' | 'after' | 'inRow'>) => {
    const weak = kind === 'weak', field = kind === 'first' || kind === 'last';
    // "Nazwisko i imię: Pan Jan Brajan": the surname may stand first.
    const lead = kind === 'reversed' ? clean(value).match(ANY_WORD) ?? [] : [];
    if (lead.length > 1 && DEGREE_WORDS.has(fold(lead[0])) && !clean(value).startsWith(`${lead[0]}.`) && !DEGREE_WORDS.has(fold(lead[1])) && !isGone(lead[0]) && !lead.slice(1, 5).some(looksLikeSurname)) return true;
    let rest = nameValue(value).replace(DATA, ',');
    if (WITHHELD.test(rest) || (nextLine && otherField(rest))) return false;
    const run: string[] = [];
    let index = 0, dangling = false, stopped = false;
    const read = () => {
      for (;;) {
        const word = rest.match(NEXT_WORD);
        if (!word || !(isGone(word[1]) || isParticle(word[1]))) break;
        dangling = isParticle(word[1]);
        stopped = !dangling && word[1].length > 2 && word[0].endsWith('.');
        if (!dangling) run.push(word[1]);
        rest = rest.slice(word[0].length);
      }
    };
    read();
    // "ANNA" and "TESTOWA": the name on two lines.
    const second = nameValue(after[0] ?? '');
    if (!field && !inRow && run.length === 1 && !clean(rest) && !second.includes(' ') && isGone(second)) { rest = second; read(); index = 1; }

    if (!run.length) {
      const pieces = piecesOf(rest);
      const first = pieces[0];
      if (!first) return false;
      // "Dane osobowe: Brajan Kucharz": an unknown first name and a surname that is also a job. "CV: Doświadczony Kucharz" is a title.
      const last = first[first.length - 1], data = kind !== 'weak' || isDataTitle(part);
      if ((separated || nextLine) && first.length > 1 && first.length < 4 && unknown(first[0]) && (isPlainWord(last) || TITLES.has(fold(last))) && JOB_SURNAME.test(fold(last))
        && (data ? !nextLine || !ENGLISH_TITLE.test(fold(last)) : capital(first[0]) && capital(last) && !ADJECTIVE.test(fold(first[0])) && !ENGLISH_TITLE.test(fold(last)))) return true;
      const single = first.length === 1 && first[0].length > 1 && unknown(first[0]) && capital(first[0]);
      // "Kucharz, Jan, ur. 1990": a surname and a first name with a comma between them.
      const alone = pieces.slice(0, 3).filter(piece => piece.length === 1).map(piece => piece[0]);
      if ((separated || nextLine || capital(first[0])) && (alone.some(isFirstName) || (pieces[1]?.length === 1 && single && capital(pieces[1][0]) && unknown(pieces[1][0])))) return true;
      if (nextLine) {
        if (pairIn(first)) return true;
        if (!weak) return first.length === 1 && (unknown(first[0]) || (kind === 'last' && hasFirstName && capital(first[0]) && isPlainWord(first[0])));
        // "CV" above "Logistyka" is a title; a first name, or another line like a name below it, may be the name.
        const below = otherField(clean(after[0] ?? '')) ? [] : piecesOf(nameValue(after[0]))[0] ?? [];
        return single && (isFirstName(first[0]) || ((below.length === 1 || below.length === 2) && below.every(word => capital(word) && (isGone(word) || isFirstName(word) || unknown(word)))));
      }
      if (separated) return !weak || single || pieces.some(pairIn);
      // Without a colon it may be a sentence: "Dane osobowe przetwarzane zgodnie z RODO".
      return single || (field && capital(first[0])) || ((!weak || capital(first[0]) || !first.some(word => SENTENCE_WORD.test(word))) && pieces.some(pairIn));
    }

    const next = clean(after[index] ?? '');
    // One word, or a name with a space after every letter.
    if (run.length < (field ? 1 : 2) || run.every(word => word.length === 1)) return true;
    if (dangling && !clean(rest)) return true;
    // "Nazwisko i imię" with three unknown words: nobody can tell where the surname ends.
    if (kind === 'reversed' && run.length > 2 && !run.some(isFirstName)) return true;
    // Only given names so far, or an initial instead of the surname: the surname may still come.
    const open = (kind === 'first' && !hasSurname) || (!field && (run.every(isFirstName) || run.some(word => word.length === 1)));
    // "Nazywam się Jan Przykładowy. Posiadam doświadczenie": a whole name, a full stop and the next sentence.
    if (stopped && !open && NEXT_SENTENCE.test(rest)) return false;
    if (clean(rest)) {
      // Other words stand directly after the name: "Anna Testowa vel Qwerty", "Anna Testowa / Qwerty".
      const words = (rest.split(/[,;|:\d]/)[0].match(ANY_WORD) ?? []) as string[];
      const end = words.findIndex(explained);
      if (words.slice(0, end < 0 ? words.length : end).some(word => unknown(word) && capital(word))) return true;
      const following = piecesOf(rest)[0] ?? [];
      return open && following.length === 1 && unknown(following[0]) && capital(following[0]);
    }
    const broken = HYPHEN_END.test(rest);
    if (otherField(next)) return false;
    if (broken) return true;
    const list = piecesOf(nameValue(next))[0] ?? [];
    const hyphen = HYPHEN_START.test(after[index] ?? '');
    if (list.length === 1) {
      if (run.some(word => word.toLowerCase() === list[0].toLowerCase())) return false;
      // Below a title ("CV") the name stands in its own line, like any header name.
      if (hyphen && weak && nextLine && !separated) return isBroken(after[index] ?? '', after[index + 1]);
      // A whole name in a cell of a table ends there.
      if (inRow && !open && !hyphen) return false;
      // "CV", the name and "Kraśnik, ul. Polna 5" below it: an address.
      if (weak && nextLine && ADDRESS.test(next)) return false;
      return (capital(list[0]) || !capital(run[0])) && (isGone(list[0]) || unknown(list[0]) || ((open || hyphen) && (isPlainWord(list[0]) || TITLES.has(fold(list[0])))));
    }
    return open && !list.every(isGone) && pairIn(list);
  };
  /** The same question for a name in its own header line, without a label. Here a word below the name is usually a job or a
   * town, so only a hyphen, a particle or a line that ends with a given name says that the surname goes on. */
  const headerGoesOn = () => {
    const lines = text.split('\n').filter(line => line.trim());
    return lines.slice(0, 15).some((line, index) => {
      const words = nameValue(line).replace(/\s*[-–—]+$/, '').split(' ');
      const next = lines[index + 1] ?? '', last = words[words.length - 1];
      if (words.length > 6 || !capital(words[0]) || !ONLY_WORDS.test(words.join(' ')) || isLabel(clean(line)) || !words.every(word => (isGone(word) || isParticle(word) || unknown(word)))) return false;
      const tail = line.match(/(\s*)[-–—]+\s*$/), list = piecesOf(nameValue(next))[0] ?? [];
      const read = words.every(word => isGone(word) || isParticle(word));
      // "Xymena Qwerty-" and "Jan van der" are not read as names at all.
      if (words.length > 1 && !HYPHEN_START.test(line) && (isParticle(last) || (tail && !read))) return true;
      if (!list.length || otherField(clean(next))) return false;
      if (words.length === 1 && !/^(?:first|last)$/.test(labelOf(clean(lines[index - 1] ?? '')) ?? '')) {
        // "Anna" above "Maria Testowa", "Brajan" above "van der Testowy".
        if (list.length > 1 && (isFirstName(last) ? isGone(list[0]) || isParticle(list[0]) : isParticle(list[0]) && !capital(list[0]))) return true;
      }
      if (!read) return false;
      // "Jan Przykładowy -" above "Programista" is a name and a job; "Anna Testowa-" above "Kucharz" is a surname.
      if (tail) return !tail[1] || !explained(list[0]);
      if (HYPHEN_START.test(next)) return isBroken(next, lines[index + 2]);
      // "Anna Maria" above "Testowa"
      if (words.length < 2 || !isFirstName(last) || ADDRESS.test(next) || words.some(word => word.toLowerCase() === list[0].toLowerCase())) return false;
      return list.length === 1 ? capital(list[0]) && (unknown(list[0]) || isGone(list[0])) : !list.every(isGone) && words.every(isFirstName) && pairIn(list);
    });
  };
  for (const label of labels) {
    // The father's first name is not the candidate's.
    if ((label.own || label.kind !== 'first') && holds(label)) return true;
  }
  if (headerGoesOn()) return true;
  for (const match of Array.from(text.matchAll(INTRO))) {
    const value = clean(match[1]);
    const after = text.slice(match.index + match[0].length).slice(0, 500).split('\n').slice(1).filter(line => line.trim());
    const given = /^mam/i.test(match[0]);
    // "Mam na imię Brajan, a na nazwisko Kowalski"
    if (given && /nazwisk/i.test(match[1])) return true;
    if (holds({ kind: given ? 'first' : 'full', part: '', separated: true, value: value || after[0] || '', nextLine: !value, after: value ? after : after.slice(1), inRow: false })) return true;
  }
  return false;
}

const BORN = new RegExp(String.raw`(?<!\p{L})(?:ur\.|ur(?= ?:? ?\d)|urodz\p{L}*|born|data ur\p{L}*|date of birth|dob(?!\p{L}))|(?<!\d)(?:1[89]|[2-6]\d) ?(?:lat|lata|l\.|years old|y/o)\s*(?:$|[),;|])`, 'iu');
const CELL_END = new RegExp(String.raw`[|•·;,\t/()]| [-–—]+ |(?<=\p{Ll}\p{Ll}) ?[:=]`, 'iu');
/** First words of tools with a two-word name ("Spring Boot", "React Native"). */
const TOOL = /^(?:spring|react|node|angular|vue|ruby|visual|power|google|amazon|apache|adobe|machine|data|big|deep)$/;
/** Endings of surnames that few other words in small letters have, and the nouns that stand before such an adjective ("kuchnia włoska"). */
const SURNAME_ENDING = /(?:(?:sk|ck|dzk)[iay]|wicz|czyk|czak|enko)$/;
const ADJECTIVE_NOUN = /^(?:kuchni|branz|firm|szkol|obslug|prac|opiek|jednostk|sluzb|kancelari|uczelni|produkcj|sztuk|literatur|filologi|obywatelstw|narodowosc|rynek|przemysl|zaklad|jezyk|kurs|ksiegowosc|straz|kontrol|dzial|dokumentacj|prawo)/;
const INITIAL_NAME = new RegExp(String.raw`^\s*(?:\p{Lu}\. ?(${WORD})|(${WORD}) \p{Lu}\.)(?=\s*(?:$|[^\p{L}\s.]|ur))`, 'u');
const PLACE_LINE = /(?:^|[\s,(])(?:woj\.|wojew|pow\.|gm\.|ul\.|al\.|os\.|\d{2}-\d{3})/i;

/** "Truck Driver", "Kierowca Autobusu": the shape of a name, but the words of a job title. A Polish job word in the second
 * place ("Brajan Kucharz") is more often a surname. */
export const isTitleName = (name: PersonName, isPlainWord: (word: string) => boolean) =>
  isPlainWord(name.first) || TITLES.has(fold(name.first)) || ENGLISH_TITLE.test(fold(name.last.split(' ').pop() ?? ''));

/** True when a header line starts with something like a name that is not being removed, next to other data ("Brajan Kowalski,
 * ur. 1990", "Kucharz | Brajan Kowalski") or in small letters ("brajan kowalski"). Used only when no first name, label or
 * e-mail address confirms the candidate. `name`: the header line taken for the name. Below a job title any two unknown
 * words count; below a line that may well be the name, only those with a date of birth or the ending of a surname, because
 * other words there are usually a town or a skill. */
export function headerHidesName(head: string, name: PersonName | null, contact: boolean, removed: string[], isPlainWord: (word: string) => boolean): boolean {
  const gone = new Set(removed.flatMap(part => fold(part).split(' ')));
  const doubtful = !name || isTitleName(name, isPlainWord);
  const unknown = (word: string) => { const f = fold(word); return f.length > 1 && !gone.has(f) && !isPlainWord(word) && !STOP.has(f) && !THING_WORDS.has(f) && !TOOL.test(f) && !FIRM_WORDS.has(f) && !CITIES.has(f) && !TITLES.has(f) && !ENGLISH_TITLE.test(f) && !/^(?:mezczyzna|kobieta)$/.test(f); };
  /** "Brajan Kucharz": the surname is also a job. "Doświadczony Kucharz" is a job. */
  const jobSurname = (list: string[]) => list.length === 2 && unknown(list[0]) && !ADJECTIVE.test(fold(list[0])) && JOB_SURNAME.test(fold(list[1]))
    && (isPlainWord(list[1]) || TITLES.has(fold(list[1]))) && !ENGLISH_TITLE.test(fold(list[1]));
  const lines = head.split('\n');
  /** A line of one unknown word in small letters. */
  const lonely = (line = '') => { const word = clean(line.slice(0, 200)); return LOWER.test(word) && word.length > 2 && ONLY_WORDS.test(word) && !word.includes(' ') && unknown(word) ? fold(word) : ''; };
  const alone = (part: string) => { const word = clean(part.slice(0, 200)); return capital(word) && ONLY_WORDS.test(word) && !word.includes(' ') && unknown(word) ? word : ''; };
  return lines.some((raw, index) => {
    // "brajan" above "kowalski", below a job title.
    const second = lonely(raw) && lonely(lines[index + 1]);
    if (second && doubtful && (name || SURNAME_ENDING.test(second))) return true;
    const line = withoutDegrees(withoutPatrons(raw.slice(0, 2000)));
    const born = BORN.test(line), place = PLACE_LINE.test(line);
    if (doubtful) {
      // "BRAJAN" above "KOWALSKI", "Kowalski, Brajan, ur. 1990", "B. Kowalski, ur. 1990"
      const pair = [alone(line), alone(withoutDegrees(lines[index + 1] ?? ''))];
      if (pair.every(Boolean) && pair.some(looksLikeSurname)) return true;
      const cells = line.split(',').slice(0, 2).map(alone);
      if (cells.length > 1 && cells.every(Boolean) && (born || cells.some(looksLikeSurname))) return true;
      const initial = raw.slice(0, 200).match(INITIAL_NAME), word = initial?.[1] ?? initial?.[2];
      if (word && unknown(word) && (born || looksLikeSurname(word))) return true;
    }
    let before = '';
    for (const cell of line.split(CELL_END).slice(0, 12)) {
      const label = before;
      before = fold(clean(cell));
      // "Miasto: Nowa Dęba", "Firma: Zielone Pola"
      if (FIELD_LABEL.test(label) || isThing(label)) continue;
      let list = clean(cell).match(LEADING_WORDS)?.[0].split(' ') ?? [];
      const stop = list.findIndex(word => STOP.has(fold(word)) || /^urodz/.test(fold(word)));
      if (stop >= 0) list = list.slice(0, stop);
      if (list.length < 2 || STREET.test(clean(cell)) || isHeading(clean(cell))) continue;
      if (list.every(word => LOWER.test(word))) {
        const whole = stop >= 0 || !ANY_LETTER.test(clean(cell).slice(list.join(' ').length));
        const last = fold(list[list.length - 1]);
        if (doubtful && !label && whole && jobSurname(list)) return true;
        if (label || !whole || list.length > 3 || !list.every(word => word.length > 2 && unknown(word)) || isThing(list.join(' '))) { if (!born) continue; }
        else if (born || (name && doubtful) || (doubtful && contact) || (SURNAME_ENDING.test(last) && !ADJECTIVE_NOUN.test(fold(list[0])))) return true;
        if (born && list.length <= 3 && list.some(unknown)) return true;
        continue;
      }
      const capitals = list.findIndex(word => !capital(word) && !isParticle(word));
      if (capitals >= 0) list = list.slice(0, capitals);
      list = list.filter(word => !isParticle(word));
      // "Dane Johnson": here "Dane" is a first name, unlike in "Dane Kontaktowe" and "Dane Kandydata".
      if (doubtful && list.length === 2 && fold(list[0]) === 'dane' && unknown(list[1]) && !/(?:[wnt]e|ych)$|^(?:osob|kandydat|aplikant|pracowni|uczestni|firm)/.test(fold(list[1]))) return true;
      const job = list.findIndex(word => !isPlainWord(word) && !TITLES.has(fold(word)));
      const titled = job > 0;
      if (titled && list.length - job > 1) list = list.slice(job);
      if (list.length < 2 || list.length > 4 || isThing(list.join(' ')) || list.some(word => gone.has(fold(word)))) continue;
      if (doubtful && jobSurname(list)) return true;
      // "Mykhailo Kucharz, ur. 1990": with a date of birth one unknown word is enough.
      if (born ? list.some(unknown) : list.every(unknown) && ((doubtful && !titled) || (!place && looksLikeSurname(list[list.length - 1])))) return true;
    }
    return false;
  });
}

/** Names with a known first name, also in small letters or next to other data on the same line. After the first one the
 * search ends at the next section heading, so ordinary words further down stay in the CV.
 * `inline`: other text stands before the name ("Handlowiec | Anna Testowa"); `role`: a description ("Opiekun: Anna Testowa").
 * `address`: "Stanisława Staszica 12" is more likely a street and "Maria Cosmetics" a company; removed, but never the candidate. */
export function headerNames(text: string, isPlainWord: (word: string) => boolean) {
  const names: PersonName[] = [], inline: PersonName[] = [], role: PersonName[] = [], address: PersonName[] = [], parts: string[] = [];
  const rawLines = text.split('\n').filter(value => value.trim()).slice(0, 15).map(line => line.slice(0, 2000));
  const lines = rawLines.map(line => withoutDegrees(withoutPatrons(line.replace(INTRO_WORDS, ''))));
  // Match explicit third-party labels to their own value line only, not a later standalone occurrence of the same name.
  const labelledRoles = new Map<number, PersonName[]>();
  const bounded = rawLines.join('\n');
  const roleLabels = labelsIn(bounded).filter(label => !label.own && (label.kind === 'full' || label.kind === 'reversed') && OTHER_WORD.test(fold(label.part)));
  const otherNames = roleLabels.length ? labelledNames(bounded, isPlainWord).others : [];
  for (const label of roleLabels) {
    const value = person(withoutTitle(words(nameValue(label.value)), isPlainWord), label.kind === 'reversed');
    if (!value || !otherNames.some(name => sameName(value, name))) continue;
    const list = labelledRoles.get(label.valueLine) ?? [];
    list.push(value); labelledRoles.set(label.valueLine, list);
  }
  const single = (line = '') => { const word = clean(line).replace(/[\s,.-]+$/, ''); return ONLY_WORDS.test(word) && !word.includes(' ') ? word : ''; };
  const surname = (line?: string) => { const word = single(line); return word && capital(word) && !isPlainWord(word) && !isHeading(word) && !LABEL_WORD.test(word) && !isThing(word) ? word : ''; };
  for (let index = 0; index < lines.length; index++) {
    if (names.length && isHeading(lines[index])) break;
    const line = lines[index];
    const roleValues = labelledRoles.get(index) ?? [];
    const lineNamesStart = names.length;
    // The name on two lines: "JAN" and "PRZYKŁADOWY".
    if (single(line) && isFirstName(single(line)) && !names.length) {
      const other = surname(lines[index + 1]) || surname(lines[index - 1]);
      if (other) { names.push(person([single(line), other])!); continue; }
    }
    for (const match of Array.from(line.matchAll(CELL))) {
      const after = line.slice(match.index + match[0].length);
      const before = fold(clean(line.slice(0, match.index)));
      for (const cell of match[0].split(/ [-–—]+ |[–—]/)) {
        const part = clean(cell).replace(/ (?:ur|tel|e-?mail|adres)$/i, '').replace(/[\s-]+$/, '');
        if (!part || !ONLY_WORDS.test(part)) continue;
        let list = part.split(' ').filter(word => !LABEL_WORD.test(word));
        const at = list.findIndex(isFirstName);
        if (at < 0 || list.slice(0, at).some(word => THING_WORDS.has(fold(word)))) continue;
        // "Programista Jan Przykładowy"
        while (list.length > 2 && isPlainWord(list[0]) && !isFirstName(list[0])) list = list.slice(1);
        list = withoutTitle(list, isPlainWord);
        if (list.length < 2 || list.length > (list.some(word => PARTICLES.has(word)) ? 6 : 4) || !list.some(isFirstName) || (list.length > 2 && isParticle(list[list.length - 1]))) continue;
        if (list.some(word => STOP.has(word.toLowerCase())) || list.filter(isPlainWord).length >= 2) continue;
        if (list.some(word => FIRM_WORDS.has(fold(word)))) address.push(person(list)!);
        else if (isGenitive(list[at > 0 && at < list.length ? at : 0]) && /ego$/i.test(list[list.length - 1]) || isGenitive(list[0]) && /^\d{1,4} ?[a-z]?(?:\/\d{1,4})?(?:\s*,|\s+m\.|\s*$|\s+\d{2}-\d{3})/i.test(after)) address.push(person(list)!);
        else {
          const name = person(list)!;
          names.push(name);
          const labelledRole = roleValues.some(value => sameName(value, name));
          if (labelledRole || (ANY_LETTER.test(before) && !isHeading(before))) {
            inline.push(name);
            if (labelledRole || /:\s*$/.test(line.slice(0, match.index)) || OTHER_WORD.test(before)) role.push(name);
          }
          parts.push(...spacedSurname(line, isPlainWord));
          if (/-\s*$/.test(line) && surname(lines[index + 1])) parts.push(surname(lines[index + 1]));
        }
      }
    }
    // A name after a qualifier without a colon need not be recognised as a header cell; it is still a role, never an own line.
    for (const value of roleValues) {
      if (!names.slice(lineNamesStart).some(name => sameName(name, value))) {
        names.push(value); inline.push(value); role.push(value);
      }
    }
  }
  return { names, inline, role, address, parts };
}

/** "Xymena van der Qwerty" -> "Xymena Qwerty", for a check that expects capitalised words only. */
export const withoutParticles = (line: string) => line.split(' ').filter((word, index, all) => !index || index === all.length - 1 || !isParticle(word)).join(' ');
/** The name with the particles it has in the CV: "Xymena Qwerty" -> "Xymena van der Qwerty". */
export function withParticles(name: PersonName, lines: string[]): PersonName {
  const wanted = fold(`${name.first} ${name.last}`).split(' ');
  for (const line of lines) {
    const list = line.slice(0, 2000).split(NOT_WORD).filter(Boolean);
    if (!list.some(isParticle)) continue;
    const start = list.findIndex(word => fold(word) === wanted[0]);
    if (start < 0) continue;
    let end = start, matched = 0;
    for (; end < list.length && matched < wanted.length; end++) {
      if (fold(list[end]) === wanted[matched]) matched++;
      else if (!isParticle(list[end])) break;
    }
    if (matched === wanted.length && end - start > matched) return { first: name.first, last: list.slice(start + 1, end).map(titleCase).join(' ') };
  }
  return name;
}
/** What to look for in the text: the particles only together with the surname, so "de" or "la" elsewhere stays. */
export const partsOf = (name: PersonName) => {
  const list = name.last.split(' ');
  return [name.first, ...(list.some(isParticle) ? [name.last] : []), ...list.filter(word => !isParticle(word))];
};
/** "Informacje Osobiste" has the shape of a name, but it is the title of the personal data. */
export const isDataTitle = (line: string) => CANDIDATE_DATA.test(fold(nameValue(line)));
/** The first line that holds the name; the whole length when it is not there. */
export const lineOf = (name: PersonName, lines: string[]) => {
  const [first, ...rest] = fold(`${name.first} ${name.last}`).split(' ');
  const folded = lines.map(fold);
  const whole = folded.findIndex(line => line.includes(first) && rest.every(word => line.includes(word)));
  const index = whole < 0 ? folded.findIndex(line => line.includes(first)) : whole;
  return index < 0 ? lines.length : index;
};
export const hasKnownFirstName = (name: PersonName) => [name.first, ...name.last.split(' ')].some(isFirstName);
export const startsWithFirstName = (name: PersonName) => isFirstName(name.first);

/** A short line of plain words that may be a name nobody recognised; used when the only name comes from a later section. */
export const hasUnexplainedLine = (head: string, isPlainWord: (word: string) => boolean) => head.split('\n').some(line => {
  const part = nameValue(line.split(/[,|;:\t\d(]/)[0]);
  const list = part.split(' ');
  return list.length >= 2 && list.length <= 4 && ONLY_WORDS.test(part) && !isHeading(part) && !isThing(part) && !list.some(isPlainWord);
});

/** A known first name before another capitalised word, outside names of streets and institutions. */
function hasNamePair(text: string, isPlainWord: (word: string) => boolean) {
  for (const line of withoutPatrons(text).split('\n')) {
    for (const match of Array.from(line.matchAll(CAPITAL_PAIR))) {
      if (!isFirstName(match[1]) || isPlainWord(match[2])) continue;
      // "Uniwersytet Jana Testowskiego", "Akademia Jana Testosza"
      if (isGenitive(match[1]) && (/ego$/i.test(match[2]) || fold(match[1]) === 'jana') && INSTITUTION.test(line.slice(Math.max(0, match.index - 80), match.index))) continue;
      return true;
    }
  }
  return false;
}

/** True when the text to be sent may still hold the candidate's name.
 * `sure`: the candidate's name was given by a label in the personal data, has a known first name in the header or matches
 * the e-mail address. Then other people in the text (referees) do not stop the file. Without it, every "known first name +
 * capitalised word" does. */
export function mayHoldName(redacted: string, options: { found: boolean; sure: boolean; contact: boolean; isPlainWord: (word: string) => boolean }) {
  const { found, sure, contact, isPlainWord } = options;
  // Contact data without any name: this is not an anonymous CV, we just did not recognise the name.
  if (!found && contact) return true;
  // The tag itself reads like the heading "Dane osobowe".
  const text = withoutMarkers(redacted, '(Anonim)');
  const labelled = labelledNames(text, isPlainWord);
  if (labelled.own.length || labelled.others.length) return true;
  const top = text.split('\n').filter(line => line.trim()).slice(0, 15);
  // Even a recognised name does not excuse another one above the first section.
  const end = top.findIndex((line, index) => index > 0 && isHeading(line));
  if (hasNamePair(top.slice(0, end < 0 ? 15 : end).join('\n'), isPlainWord)) return true;
  if (sure) return false;
  const { names, address } = headerNames(text, isPlainWord);
  if (names.length || address.length) return true;
  const lines = top.map(line => clean(withoutDegrees(line)));
  // A first name alone in its line or cell, or a name with a space after every letter.
  if (lines.some(line => isFirstName(line) || SPACED_LETTERS.test(line))) return true;
  if (lines.slice(0, 3).some(line => { const cells = line.split(/ ?[,|;] ?/); return cells.length <= 2 && !isHeading(line) && cells.some(isFirstName); })) return true;
  if (!found && top.slice(0, 3).some(line => INITIAL_AND_SURNAME.test(clean(line)))) return true;
  // Two capitalised words after an abbreviation we do not know: "tech. bud. Xymena Qwerty".
  if (!found && top.slice(0, 3).some(line => { const pair = withoutPatrons(line).trim().match(AFTER_ABBREVIATION); return !!pair && !isPlainWord(pair[1]) && !isPlainWord(pair[2]); })) return true;
  // An unknown name on two lines: "XYMENA" and "QWERTY".
  if (!found && lines.length > 1 && lines.slice(0, 2).every(line => ONLY_WORDS.test(line) && !line.includes(' ') && line.length > 2 && capital(line)
    && !isPlainWord(line) && !isThing(line) && !isHeading(line))) return true;
  // The first line in small letters ("oleksandr przykładowy" outside the list) cannot be told from a name.
  const beforeCell = (lines[0] ?? '').split('|')[0], start = beforeCell.split(/[,;(]/)[0].trim();
  if (LOWER.test(start) && !(start !== beforeCell.trim() && ADJECTIVE_NOUN.test(fold(start))) && /^\S+ \S+(?: \S+)?$/.test(start) && ONLY_WORDS.test(start)
    && !start.split(' ').some(word => isPlainWord(word) || STOP.has(word))) return true;
  return hasNamePair(text, isPlainWord);
}
