// SC-005bb (#1091): candidate names that the plain "Imię Nazwisko" header line in lib/cv-bulk.ts does not cover.
// Shared by the browser bundle through lib/cv-bulk.ts: no imports, no secrets, nothing is logged.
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
const WEAK_LABEL = 'dane osobowe|dane kandydata|dane kandydatki|personal data|personal details|personal information|kandydat(?:ka)?(?: ?/ ?(?:ka|kandydatka))?|candidate|applicant|curriculum vitae|cv|życiorys(?: zawodowy)?|zyciorys(?: zawodowy)?|resume';
const FIRST_LABEL = `${FIRST}|first names?|given names?|forenames?`;
const LAST_LABEL = 'nazwisko|last name|surname|family name';
const label = (names: string) => new RegExp(`^(?:${names})(?![\\p{L}\\p{N}])(.*)$`, 'iu');
const LABELS = { reversed: label(REVERSED_LABEL), full: label(FULL_LABEL), weak: label(WEAK_LABEL), first: label(FIRST_LABEL), last: label(LAST_LABEL) };
const KINDS = ['reversed', 'full', 'weak', 'first', 'last'] as const;
// "Imię i nazwisko kandydata:" is the candidate; "Imię i nazwisko opiekuna:" is somebody else.
const OWN_WORD = /kandydat|aplik|uczestni|pracownik|wnioskodawc|zglaszaj|ubiega|candidate|applicant/;
const OWN_SUFFIX = new RegExp(String.raw`^ (?:kandydat|aplik|uczestni|pracownik|wnioskodawc|zgłaszaj)\p{L}*(?:/\p{L}+)?`, 'iu');
const OTHER_WORD = /ojc|matk|rodzic|opiekun|przelozon|referent|referencj|osoby|polecaj|kierownik|promotor|malzon|panienski|rodow/;
/** Labels of other fields: in a table they are headers, not values. */
const FIELD_LABEL = new RegExp(String.raw`^(?:tel|telefon|e-?mail|adres|data|miejsce|miejscowosc|wiek|obywatelstwo|stanowisko|phone|address|date|nationality|position|plec|pesel)(?![\p{L}\p{N}])`, 'u');

const INTRO = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:nazywam się|nazywam sie|mam na imię|mam na imie|my name is)(?![\p{L}\p{N}])[ \t:]*([^\n]{0,120})`, 'giu');
// "Nazywam się Anna Testowa" alone in a line: the introduction is not a part of the name.
const INTRO_WORDS = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:nazywam się|nazywam sie|mam na imię|mam na imie|my name is)(?![\p{L}\p{N}])`, 'giu');
const MAIDEN = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:z domu|z d\.|de domo|née)[ \t]{1,3}(\p{Lu}[\p{L}’'-]*)`, 'gu');
// "Imię i nazwisko: nie podano" is an anonymous CV, not a name.
const WITHHELD = new RegExp(String.raw`^(?:nie (?:podano|podaję|podaje|dotyczy)|brak|ukryt[eoay]|anonim\p{L}*|do wiadomości|usunięt[eoay]|zanonimizowan[eoay]|poufne|n/a|not provided|hidden|confidential|anonymous|dane osobowe)(?![\p{L}\p{N}])`, 'iu');
// Words that end a name written without a comma ("Nazywam się Jan Przykładowy i mam 10 lat doświadczenia").
const STOP = new Set('i oraz a z ze w we na od do mam jestem and with from i\'m am ur tel telefon e-mail email mail adres data'.split(' '));
const PARTICLES = new Set('de da di du del dos la van von der den el al bin'.split(' '));

// Section headings, matched on folded text. A personal section still describes the candidate; the others end the header.
const heading = (names: string) => new RegExp(`^(?:(?:${names})(?![\\p{L}\\p{N}])|[\\p{L}]+ (?:${names}) ?:?$)`, 'u');
const REFERENCES = heading('referencj[ei]|references?|referees?|rekomendacj[ei]|recommendations?|osoby (?:polecajace|kontaktowe|do kontaktu)|osoba (?:polecajaca|do kontaktu)|opinie');
// "Osoba do kontaktu: Anna Testowa" names somebody else in this one line only.
const CONTACT_PERSON = /^osob[ay] (?:kontaktowe|kontaktowa|do kontaktu) ?: ?\S/;
const CANDIDATE_DATA = heading('dane osobowe|dane kandydat(?:a|ki)|personal (?:data|details|information)');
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
const INITIAL_AND_SURNAME = new RegExp(String.raw`^(?:\p{Lu}\. ?\p{Lu}\p{L}[\p{L}-]*|\p{Lu}\p{L}[\p{L}-]* \p{Lu}\.)$`, 'u');
const CAPITAL_PAIR = new RegExp('(?<![\\p{L}\\p{N}-])(\\p{Lu}[\\p{L}-]*)[ \\t]+(?=(\\p{Lu}[\\p{L}-]*))', 'gu');
/** "CV Jan Przykładowy", "Imię Anna": the label is not a part of the name. */
export const LABEL_WORD = /^(?:cv|imię|imie|imiona|nazwisko|name|surname)$/i;
const PAREN_SUFFIX = new RegExp(String.raw`^ ?\([\p{Ll} /]{0,30}\)`, 'u');
const LOWER_QUALIFIER = new RegExp(String.raw`^[\p{Ll}\s/().’'-]+$`, 'u');
const ANY_CAPITAL = new RegExp(String.raw`\p{Lu}`, 'u');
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
const DEGREE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:(?:mgr|inż|inz|dr|hab|prof|lic|lek|mec|adw|pan|pani|mr|mrs|miss|phd|msc|bsc|mba)(?![\p{L}\p{N}])\.?|(?:n\. ?(?:o )?(?:med|zdr|farm|hum|tech|ekon|prawn|roln|wet|społ)|ms|med|dent|arch|ks|eng|ph\.d|r\.pr)\.)`, 'giu');
const INITIAL = new RegExp(String.raw`(?<![\p{L}\p{N}.])\p{Lu}\.(?=\s?\p{Lu}\p{L})`, 'gu');
const NICKNAME = new RegExp(String.raw`\((\p{Lu}\p{Ll}{1,30})\)`, 'gu');
const ONE_CAPITAL_WORD = new RegExp(String.raw`(?:^|[^\p{L}\s])\s*(\p{Lu}[\p{L}-]*)\s+$`, 'u');
const NEXT_CAPITAL = new RegExp('^\\s+\\p{Lu}', 'u');
/** "Jan Pan", "Anna Lek": after a single capitalised word these are a surname. "Pan Jan" and "Jan Przykładowy MBA" are not. */
function isSurnameAt(word: string, at: number, line: string): boolean {
  if (word.endsWith('.') || !capital(word)) return false;
  const before = line.slice(Math.max(0, at - 60), at).match(ONE_CAPITAL_WORD)?.[1];
  return !!before && (isFirstName(before) || !NEXT_CAPITAL.test(line.slice(at + word.length)));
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
const person = (found: string[], reversed = false): PersonName | null => {
  if (found.length < 2) return null;
  // "Testowa Anna": the only known first name comes after the surname.
  const surnameFirst = reversed ? !(isFirstName(found[0]) && !isFirstName(found[found.length - 1])) : !isFirstName(found[0]) && isFirstName(found[found.length - 1]);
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
/** Same person written in any order. */
export const sameName = (a: PersonName, b: PersonName) => {
  const key = (name: PersonName) => `${name.first} ${name.last}`.toLowerCase().split(' ').sort().join(' ');
  return key(a) === key(b);
};

/** A word with a hyphen at the end of the line, the first word of the next line and the rest of that line. */
const BROKEN_SURNAME = new RegExp(String.raw`(?<![\p{L}-])(\p{L}[\p{L}’']{1,60}) ?[-–—][ \t]*\n\s{0,20}(\p{L}[\p{L}’']{1,60})([^\n]{0,200})`, 'gu');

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

type Labelled = {
  /** Names of the candidate: labelled in the header or in the personal data. */
  own: PersonName[];
  /** Names labelled in another section; they are removed, but they may belong to somebody else. */
  others: PersonName[];
  /** The part of `others` that may be the candidate when nothing else is known (not from the references). */
  uncertain: PersonName[];
  parts: string[];
  /** There is a value, but not one we can read. */
  unread: boolean;
  /** Only a part of the value was read, so the rest of the name may stay in the text. */
  partial: boolean;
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
  const result: Labelled = { own: [], others: [], uncertain: [], parts: [], unread: false, partial: false };
  let first: string[] = [], last: string[] = [];
  let section: Section = 'candidate';
  const add = (name: PersonName, own: boolean, where: Section) => {
    if (own && where === 'candidate') { result.own.push(name); return; }
    result.others.push(name);
    if (own && where === 'other') result.uncertain.push(name);
  };
  // "Imię: Anna Nazwisko: Testowa" on one line is two cells.
  const cellsOf = (line: string) => line.slice(0, 2000).replace(/(:[^:|]{1,60}?) +(?=(?:imię|imie|nazwisko|first name|last name|surname) ?:)/gi, '$1\t').split(/[|•·;\t]/);
  const labelOf = (part: string) => KINDS.find(key => LABELS[key].test(part));
  const isLabel = (part: string) => !!labelOf(part) || FIELD_LABEL.test(fold(part));
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    section = sectionAt(lines[index], section);
    // Table rows and one-line headers: every cell may start with its own label.
    const cells = cellsOf(lines[index]);
    for (let column = 0; column < cells.length; column++) {
      const part = clean(cells[column].replace(NUMBERING, ''));
      if (!part) continue;
      let kind = labelOf(part);
      if (!kind) continue;
      let rest = part.match(LABELS[kind])![1].replace(PAREN_SUFFIX, '');
      let own = true;
      const colon = rest.slice(0, 45).search(/[:=]| [-–—] /);
      const qualifier = colon > 0 ? rest.slice(0, colon).trim() : '';
      const folded = fold(qualifier);
      if (qualifier && kind !== 'weak' && !qualifier.split(' ').some(isFirstName)
        && (OWN_WORD.test(folded) || OTHER_WORD.test(folded) || (LOWER_QUALIFIER.test(qualifier) && qualifier.split(' ').length <= 4))) {
        // "Name of company: ..." is not about a person.
        if (/^of /.test(folded) && !OWN_WORD.test(folded)) continue;
        own = OWN_WORD.test(folded);
        // Another way to write "Imię i nazwisko".
        if (kind === 'first' && folded.includes('nazwisk')) { kind = 'full'; own = !OTHER_WORD.test(folded); }
        rest = rest.slice(colon);
      } else rest = rest.replace(OWN_SUFFIX, '');
      const separated = /^\s*[:=*.…\-–—]/.test(rest);
      let value = clean(rest);
      let nextLine = false;
      if (!value) {
        // A table: the value is the next cell, or the same column of the next row.
        const next = clean(cells[column + 1] ?? '');
        if (next && !isLabel(next)) value = next;
        else {
          const row = lines.slice(index + 1, index + 4).find(line => line.trim()) ?? '';
          const rowCells = cellsOf(row);
          value = clean(cells.length > 1 && rowCells.length > 1 ? rowCells[column] ?? '' : row);
        }
        nextLine = true;
      }
      value = nameValue(value);
      if (!value || WITHHELD.test(value)) continue;
      // "Testowa, Anna"
      const comma = value.match(COMMA_NAME);
      if (comma && kind !== 'first' && kind !== 'last' && (kind === 'reversed' || isFirstName(comma[1]) || isFirstName(comma[2]))) value = `${comma[1]} ${comma[2]}`;
      const found = withoutTitle(words(value), isPlainWord);
      const known = found.some(isFirstName);
      const looksLikeName = found.length > 0 && !found.every(isPlainWord) && (known || found.every(word => capital(word) || PARTICLES.has(word)));
      if (kind === 'weak' || nextLine || !separated || !own) {
        // A section title, a sentence or the next line: it counts only when it looks like a name.
        // "CV Jan Przykładowy" is a name; "Kandydat Java Developer" and "Imię ojca" are not.
        const complete = kind === 'first' || kind === 'last' ? found.length === 1 : found.length >= 2;
        if (!complete || (nextLine && !ONLY_WORDS.test(value))) continue;
        if (nextLine && isLabel(value)) continue;
        if (kind === 'weak' && !known) {
          // "Kandydat: Xymena Qwerty": unknown words count only as a whole short value without job or section words.
          if (!ONLY_WORDS.test(value) || found.length > 4 || found.length < words(value).length || words(value).length < value.split(' ').length || found.some(isPlainWord)) continue;
          if (isThing(value) || isHeading(value)) continue;
          if (!looksLikeName) { if (separated || nextLine || (found.length === 2 && /^(?:cv|curriculum|życiorys|zyciorys|resume)/i.test(part))) { result.parts.push(...found); result.unread = true; } continue; }
        } else if (!looksLikeName && !(own && nextLine && (kind === 'full' || kind === 'reversed') && found.length <= 4 && !found.some(isPlainWord) && !isHeading(value))) continue;
      }
      if (kind !== 'weak') result.parts.push(...spacedSurname(value, isPlainWord));
      if (kind === 'first' || kind === 'last') {
        if (own && section === 'candidate') { if (kind === 'first') first = found; else last = found; }
      } else {
        const name = person(found, kind === 'reversed');
        // "Nazwisko i imię" with three unknown words: nobody can tell where the surname ends.
        if (kind === 'reversed' && !found.some(isFirstName) && found.filter(word => !isParticle(word)).length > 2) result.partial = true;
        if (name) add(name, own, section);
        else if (kind !== 'weak') {
          result.parts.push(...found);
          result.unread = true;
          if (ANY_CAPITAL.test(value.slice(found.join(' ').length))) result.partial = true;
        }
        continue;
      }
      if (!found.length) result.unread = true;
      result.parts.push(...found);
    }
  }
  // Separate fields already say which part is which: no guessing of the order ("Imię: Jean", "Nazwisko: Martin").
  if (first.length && last.length) result.own.push({ first: first.map(titleCase).join(' '), last: last.map(titleCase).join(' ') });
  for (const match of Array.from(text.matchAll(INTRO))) {
    const value = nameValue(match[1]);
    if (WITHHELD.test(value)) continue;
    let found = words(value);
    // Capitalised words belong to the name; in small letters only the first two do.
    const capitals = found.findIndex(word => !capital(word) && !PARTICLES.has(word));
    found = capitals < 0 ? found : capitals > 0 ? found.slice(0, capitals) : found.slice(0, 2);
    const name = person(found);
    if (name) result.own.push(name); else { result.parts.push(...found); result.unread = true; }
  }
  for (const match of Array.from(text.matchAll(MAIDEN))) result.parts.push(match[1]);
  return result;
}

/** Names with a known first name, also in small letters or next to other data on the same line. After the first one the
 * search ends at the next section heading, so ordinary words further down stay in the CV.
 * `inline`: other text stands before the name ("Handlowiec | Anna Testowa"); `role`: a description ("Opiekun: Anna Testowa").
 * `address`: "Stanisława Staszica 12" is more likely a street and "Maria Cosmetics" a company; removed, but never the candidate. */
export function headerNames(text: string, isPlainWord: (word: string) => boolean) {
  const names: PersonName[] = [], inline: PersonName[] = [], role: PersonName[] = [], address: PersonName[] = [], parts: string[] = [];
  const lines = text.split('\n').filter(value => value.trim()).slice(0, 15).map(line => withoutDegrees(withoutPatrons(line.slice(0, 2000).replace(INTRO_WORDS, ''))));
  const single = (line = '') => { const word = clean(line).replace(/[\s,.-]+$/, ''); return ONLY_WORDS.test(word) && !word.includes(' ') ? word : ''; };
  const surname = (line?: string) => { const word = single(line); return word && capital(word) && !isPlainWord(word) && !isHeading(word) && !LABEL_WORD.test(word) && !isThing(word) ? word : ''; };
  for (let index = 0; index < lines.length; index++) {
    if (names.length && isHeading(lines[index])) break;
    const line = lines[index];
    // The name on two lines: "JAN" and "PRZYKŁADOWY".
    if (single(line) && isFirstName(single(line)) && !names.length) {
      const other = surname(lines[index + 1]) || surname(lines[index - 1]);
      if (other) { names.push(person([single(line), other])!); continue; }
    }
    for (const match of Array.from(line.matchAll(CELL))) {
      const after = line.slice(match.index + match[0].length);
      const before = fold(clean(line.slice(0, match.index)));
      for (const cell of match[0].split(/ [-–—]+ |[–—]/)) {
        const part = clean(cell).replace(/[\s-]+$/, '');
        if (!part || !ONLY_WORDS.test(part)) continue;
        let list = part.split(' ').filter(word => !LABEL_WORD.test(word));
        const at = list.findIndex(isFirstName);
        if (at < 0 || list.slice(0, at).some(word => THING_WORDS.has(fold(word)))) continue;
        // "Programista Jan Przykładowy"
        while (list.length > 2 && isPlainWord(list[0]) && !isFirstName(list[0])) list = list.slice(1);
        list = withoutTitle(list, isPlainWord);
        if (list.length < 2 || list.length > (list.some(word => PARTICLES.has(word)) ? 6 : 4) || !list.some(isFirstName)) continue;
        if (list.some(word => STOP.has(word.toLowerCase())) || list.filter(isPlainWord).length >= 2) continue;
        if (list.some(word => FIRM_WORDS.has(fold(word)))) address.push(person(list)!);
        else if (isGenitive(list[at > 0 && at < list.length ? at : 0]) && /ego$/i.test(list[list.length - 1]) || isGenitive(list[0]) && /^\d{1,4} ?[a-z]?(?:\/\d{1,4})?(?:\s*,|\s+m\.|\s*$|\s+\d{2}-\d{3})/i.test(after)) address.push(person(list)!);
        else {
          names.push(person(list)!);
          if (ANY_LETTER.test(before) && !isHeading(before)) {
            inline.push(names[names.length - 1]);
            if (/:\s*$/.test(line.slice(0, match.index)) || OTHER_WORD.test(before)) role.push(names[names.length - 1]);
          }
          parts.push(...spacedSurname(line, isPlainWord));
          if (/-\s*$/.test(line) && surname(lines[index + 1])) parts.push(surname(lines[index + 1]));
        }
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
  const text = redacted.replaceAll('[DANE OSOBOWE]', '(Anonim)');
  const labelled = labelledNames(text, isPlainWord);
  if (labelled.own.length || labelled.others.length || labelled.unread) return true;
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
  const start = (lines[0] ?? '').split('|')[0].trim();
  if (LOWER.test(start) && /^\S+ \S+(?: \S+)?$/.test(start) && ONLY_WORDS.test(start)
    && !start.split(' ').some(word => isPlainWord(word) || STOP.has(word))) return true;
  return hasNamePair(text, isPlainWord);
}
