// SC-005bb (#1091): candidate names that the plain "Imię Nazwisko" header line in lib/cv-bulk.ts does not cover.
// Shared by the browser bundle through lib/cv-bulk.ts: no imports, no secrets, nothing is logged.
export type PersonName = { first: string; last: string };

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
zofia zosia zuzanna zygmunt żaneta zaneta`.split(/\s+/));

const WORD = String.raw`\p{L}[\p{L}’']*(?:-\p{L}[\p{L}’']*)*`;
const ONLY_WORDS = new RegExp(`^${WORD}(?: ${WORD})*$`, 'u');
const LEADING_WORDS = new RegExp(`^${WORD}(?: ${WORD}){0,5}`, 'u');
const FULL_LABEL = 'imię (?:i|oraz) nazwisko|imię/nazwisko|imię nazwisko|imiona i nazwisk[oa]|imie i nazwisko|full name|name and surname|first and last name|name';
const REVERSED_LABEL = 'nazwisko i imię|nazwisko i imiona|nazwisko i imie|surname and name';
const WEAK_LABEL = 'dane osobowe|dane kandydata|dane kandydatki|personal data|personal details|personal information|kandydat|kandydatka|candidate|curriculum vitae|cv|życiorys|zyciorys|resume';
const FIRST_LABEL = 'imię|imie|imiona|first names?|given names?';
const LAST_LABEL = 'nazwisko|last name|surname|family name';
const label = (names: string) => new RegExp(`^(?:${names})(?![\\p{L}\\p{N}])(.*)$`, 'iu');
const LABELS = { full: label(FULL_LABEL), reversed: label(REVERSED_LABEL), weak: label(WEAK_LABEL), first: label(FIRST_LABEL), last: label(LAST_LABEL) };
const INTRO = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:nazywam się|nazywam sie|mam na imię|mam na imie|my name is)(?![\p{L}\p{N}])[ \t:]*([^\n]{0,120})`, 'giu');
// "Imię i nazwisko: nie podano" is an anonymous CV, not a name.
const WITHHELD = new RegExp(String.raw`^(?:nie (?:podano|podaję|podaje|dotyczy)|brak|ukryt[eoay]|anonim\p{L}*|do wiadomości|usunięt[eoay]|zanonimizowan[eoay]|poufne|n/a|not provided|hidden|confidential|anonymous|dane osobowe)(?![\p{L}\p{N}])`, 'iu');
// Words that end a name written without a comma ("Nazywam się Jan Przykładowy i mam 10 lat doświadczenia").
const STOP = new Set('i oraz a z ze w we na od do mam jestem and with from i\'m am ur tel telefon e-mail email mail adres data'.split(' '));
const PARTICLES = new Set('de da di du del dos la van von der den el al bin'.split(' '));

const CAPITAL = new RegExp('^\\p{Lu}', 'u');
const LOWER = new RegExp('^\\p{Ll}', 'u');
const SPACED_LETTERS = new RegExp('^\\p{L}(?: +\\p{L}){4,}$', 'u');
const CAPITAL_PAIR = new RegExp('(?<![\\p{L}\\p{N}-])(\\p{Lu}[\\p{L}-]*) +(?=(\\p{Lu}[\\p{L}-]*))', 'gu');
/** "CV Jan Przykładowy", "Imię Anna": the label is not a part of the name. */
export const LABEL_WORD = /^(?:cv|imię|imie|imiona|nazwisko|name|surname)$/i;
const capital = (word: string) => CAPITAL.test(word);
const isFirstName = (word: string) => word.toLowerCase().split('-').some(part => FIRST_NAMES.has(part));
const titleCase = (word: string) => PARTICLES.has(word) ? word
  : word.split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()).join('-');
const clean = (value: string) => value.replace(/^[\s:.\-–—|•·*_/()[\]]+/, '').replace(/\s+/g, ' ').trim();

function words(value: string) {
  const found = clean(value).match(LEADING_WORDS)?.[0].split(' ') ?? [];
  const stop = found.findIndex(word => STOP.has(word.toLowerCase()));
  return stop < 0 ? found : found.slice(0, stop);
}
const person = (found: string[], reversed = false): PersonName | null => {
  if (found.length < 2) return null;
  const ordered = (reversed ? [...found.slice(1), found[0]] : found).map(titleCase);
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

type Labelled = { names: PersonName[]; parts: string[]; unread: boolean };

/** Names given next to a label or an introduction, anywhere in the text. `unread` = there is a value, but not one we can read. */
export function labelledNames(text: string, isPlainWord: (word: string) => boolean): Labelled {
  const result: Labelled = { names: [], parts: [], unread: false };
  let first: string[] = [], last: string[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    // Table rows and one-line headers: every cell may start with its own label.
    for (const cell of lines[index].slice(0, 2000).split(/[|•·;\t]/)) {
      const part = clean(cell);
      if (!part) continue;
      const kind = (['full', 'reversed', 'weak', 'first', 'last'] as const).find(key => LABELS[key].test(part));
      if (!kind) continue;
      const rest = part.match(LABELS[kind])![1];
      const separated = /^\s*[:\-–—]/.test(rest);
      let value = clean(rest);
      let nextLine = false;
      if (!value) {
        value = clean(lines.slice(index + 1, index + 4).find(line => line.trim()) ?? '');
        nextLine = true;
      }
      if (!value || WITHHELD.test(value)) continue;
      const found = withoutTitle(words(value), isPlainWord);
      const known = found.some(isFirstName);
      const looksLikeName = found.length > 0 && !found.every(isPlainWord) && (known || found.every(word => capital(word) || PARTICLES.has(word)));
      if (kind === 'weak' || nextLine || !separated) {
        // A section title, a sentence or the next line: it counts only when it looks like a name.
        // "CV Jan Przykładowy" is a name; "Kandydat Java Developer" and "Imię ojca" are not.
        const complete = kind === 'first' || kind === 'last' ? found.length === 1 : found.length >= 2;
        if (!complete || (nextLine && !ONLY_WORDS.test(value))) continue;
        if (kind === 'weak' && !known) {
          // "Kandydat: Xymena Qwerty": unknown words count only as a whole short value without job or section words.
          if (!ONLY_WORDS.test(value) || found.length > 4 || found.length < words(value).length || words(value).length < value.split(' ').length || found.some(isPlainWord)) continue;
          if (!looksLikeName) { if (separated || nextLine) { result.parts.push(...found); result.unread = true; } continue; }
        } else if (!looksLikeName) continue;
      }
      if (kind === 'first') first = found; else if (kind === 'last') last = found;
      else {
        const name = person(found, kind === 'reversed' && !(isFirstName(found[0]) && !isFirstName(found[found.length - 1])));
        if (name) result.names.push(name);
        else if (kind !== 'weak') { result.parts.push(...found); result.unread = true; }
        continue;
      }
      if (!found.length) result.unread = true;
      result.parts.push(...found);
    }
  }
  if (first.length && last.length) result.names.push(person([...first, ...last])!);
  for (const match of Array.from(text.matchAll(INTRO))) {
    const value = clean(match[1]);
    if (WITHHELD.test(value)) continue;
    let found = words(value);
    // Capitalised words belong to the name; in small letters only the first two do.
    const capitals = found.findIndex(word => !capital(word) && !PARTICLES.has(word));
    found = capitals < 0 ? found : capitals > 0 ? found.slice(0, capitals) : found.slice(0, 2);
    const name = person(found);
    if (name) result.names.push(name); else { result.parts.push(...found); result.unread = true; }
  }
  return result;
}

/** A name with a known first name in the top lines, also in small letters or next to other data on the same line. */
export function headerNames(text: string, isPlainWord: (word: string) => boolean): PersonName[] {
  const found: PersonName[] = [];
  for (const line of text.split('\n').filter(value => value.trim()).slice(0, 15)) {
    for (const cell of line.slice(0, 2000).split(/[|•·,;:\t()]| [-–—] |\d+/)) {
      const part = clean(cell);
      if (!part || !ONLY_WORDS.test(part)) continue;
      const list = part.split(' ').filter(word => !LABEL_WORD.test(word));
      if (list.length < 2 || list.length > (list.some(word => PARTICLES.has(word)) ? 6 : 4) || !list.some(isFirstName)) continue;
      if (list.some(word => STOP.has(word.toLowerCase())) || list.filter(isPlainWord).length >= 2) continue;
      found.push(person(list)!);
    }
  }
  return found;
}

export const hasKnownFirstName = (name: PersonName) => [name.first, ...name.last.split(' ')].some(isFirstName);

/** True when the text to be sent may still hold the candidate's name.
 * `sure`: the name was given by a label, has a known first name or matches the e-mail address. Then other people in
 * the text (referees) do not stop the file. Without it, every "known first name + capitalised word" does. */
export function mayHoldName(redacted: string, options: { found: boolean; sure: boolean; contact: boolean; isPlainWord: (word: string) => boolean }) {
  const { found, sure, contact, isPlainWord } = options;
  // Contact data without any name: this is not an anonymous CV, we just did not recognise the name.
  if (!found && contact) return true;
  const labelled = labelledNames(redacted, isPlainWord);
  if (labelled.names.length || labelled.unread) return true;
  if (sure) return false;
  const top = redacted.split('\n').map(line => clean(line)).filter(Boolean).slice(0, 15);
  if (headerNames(redacted, isPlainWord).length) return true;
  // A first name alone in its line, or a name with a space after every letter.
  if (top.some(line => isFirstName(line) || SPACED_LETTERS.test(line))) return true;
  // The first line in small letters ("oleksandr przykładowy" outside the list) cannot be told from a name.
  if (!found && top[0] && LOWER.test(top[0]) && /^\S+ \S+(?: \S+)?$/.test(top[0]) && ONLY_WORDS.test(top[0])
    && !top[0].split(' ').some(word => isPlainWord(word) || STOP.has(word))) return true;
  for (const match of Array.from(redacted.matchAll(CAPITAL_PAIR))) {
    if (isFirstName(match[1]) && !isPlainWord(match[2])) return true;
  }
  return false;
}
