// SC-BULK-001: shared bulk CV intake rules (browser + server, no secrets).
import { hasKnownFirstName, hasUnexplainedLine, headerHidesName, headerNames, isDataTitle, isThing, isTitleName, joinBrokenSurnames, LABEL_WORD, labelHoldsName, labelledNames, leavesTitleSurname, lineOf, mayHoldName, partsOf, restOfSurname, sameName, splitHeader, startsWithFirstName,
  orderByEmail, withoutDegrees, withoutParticles, withParticles, type PersonName } from './cv-names.ts';
import { normalizeForRedaction, withoutMarkers } from './cv-normalize.ts';

/** Max files per batch (ZIP contents count individually). */
export const BULK_MAX_FILES = 100;
/** Max size of one CV file. Below the 4.5 MB Vercel request body limit. */
export const BULK_MAX_FILE_BYTES = 4_000_000;
/** Max ZIP archive opened in the browser. */
export const BULK_MAX_ZIP_BYTES = 100_000_000;
/** Pages read from a PDF; scanned pages beyond the OCR cap are an error. */
export const BULK_MAX_PDF_PAGES = 20;
export const BULK_MAX_OCR_PAGES = 6;
/** Hard cap on OCR runs per PDF (near-blank pages that yield nothing still cost an attempt). */
export const BULK_MAX_OCR_ATTEMPTS = 10;
/** Largest image accepted for OCR (pixels); bigger photos/scans are reported as too large. */
export const BULK_MAX_IMAGE_PIXELS = 25_000_000;
/** Long side (px) of the image handed to OCR; larger inputs are downscaled first. */
export const BULK_OCR_MAX_SIDE = 2500;
/** Server time for reading one file (upload route maxDuration is 60 s). */
export const BULK_EXTRACT_BUDGET_MS = 45_000;
/** Parallel uploads from one browser tab: text files (DOCX/TXT) and files that may need OCR (PDF/images). */
export const BULK_UPLOAD_CONCURRENCY = 2;
export const BULK_OCR_UPLOAD_CONCURRENCY = 1;

/** Files that may need OCR on the server (slow): uploaded one at a time. */
export const bulkMayNeedOcr = (kind: BulkFileKind) => kind === 'pdf' || kind === 'image';

/**
 * Bulk intake reserves package slots and queues AI analyses. When the AI analysis is switched off
 * (SCREENING_AI_ENABLED != 'true') queued files would never start and the slots would stay held,
 * so no batch may be created. Returns the message shown to the recruiter, or null when allowed.
 */
export function bulkIntakeBlocked(aiEnabled: boolean) {
  return aiEnabled ? null : 'Analiza AI jest teraz wyłączona, więc nie można wgrać paczki CV. Pakiet nie został naruszony. Spróbuj ponownie później.';
}

export type BulkFileKind = 'pdf' | 'docx' | 'txt' | 'image' | 'other';
export type BulkPhase = 'awaiting_upload' | 'queued' | 'analyzing' | 'done' | 'error';
export type BulkErrorReason = 'over_limit' | 'unreadable_scan' | 'protected_pdf' | 'bad_format' | 'too_large'
  | 'no_text' | 'ocr_timeout' | 'duplicate' | 'not_uploaded' | 'analysis_failed' | 'not_eligible';
export type BulkGroup = 'passed' | 'review' | 'rejected';

/** Verify a bulk status belongs to the exact route batch and recruitment before
 * displaying candidate links or starting a background pump. A user can belong to
 * multiple companies, so an authorized RPC by itself does not bind the URL. */
export function bulkBatchRouteMatches(value: unknown, batchId: string, recruitmentId: string): boolean {
  const validUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!validUuid.test(batchId) || !validUuid.test(recruitmentId) ||
    !value || typeof value !== 'object' || Array.isArray(value)) return false;
  const batch = (value as { batch?: unknown }).batch;
  if (!batch || typeof batch !== 'object' || Array.isArray(batch)) return false;
  const b = batch as Record<string, unknown>;
  return typeof b.id === 'string' && validUuid.test(b.id) &&
    typeof b.recruitment_id === 'string' && validUuid.test(b.recruitment_id) &&
    b.id.toLowerCase() === batchId.toLowerCase() &&
    b.recruitment_id.toLowerCase() === recruitmentId.toLowerCase();
}

/** A manual group move must resolve to the exact application in the route,
 * not merely to any application the signed-in user can edit in another company. */
export function bulkMoveTargetMatches(value: unknown, companyId: string, recruitmentId: string, applicationId: string): boolean {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (![companyId, recruitmentId, applicationId].every(id => uuid.test(id))) return false;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return ([['company_id', companyId], ['recruitment_id', recruitmentId], ['id', applicationId]] as const)
    .every(([key, expected]) => typeof row[key] === 'string' && uuid.test(row[key]) && row[key].toLowerCase() === expected.toLowerCase());
}


export function bulkFileKind(name: string): BulkFileKind {
  const lower = name.toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.txt')) return 'txt';
  if (/\.(?:jpe?g|png)$/.test(lower)) return 'image';
  return 'other';
}

/** Archive entries that are not CVs (folders, OS metadata) are skipped, not counted. */
export function isIgnoredZipEntry(name: string) {
  // ZIP normally uses '/', but some archives contain backslash paths. Metadata
  // directories are not CVs even when nested or written with Windows separators.
  const path = name.replace(/\\/g, '/');
  const parts = path.split('/');
  const base = parts.pop() ?? '';
  // Hidden metadata directories and __MACOSX variants may contain files with CV-like
  // extensions. Exclude their descendants, including mixed-case and Windows ZIP paths,
  // before reserving a package slot or extracting any candidate information.
  return !base || parts.some(part => part.startsWith('.') || part.toLowerCase() === '__macosx')
    || base.startsWith('.') || base.toLowerCase() === 'thumbs.db';
}

export function displayFileName(name: string) {
  // Bidi overrides/isolates and invisible format characters can make a filename
  // appear to have another extension in the recruiter UI. Never preserve them.
  const base = (name.split(/[\\/]/).pop() ?? name)
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, '')
    .trim();
  return (base || 'plik').slice(0, 255);
}

export const statusLabel: Record<BulkPhase, string> = {
  awaiting_upload: 'oczekuje', queued: 'oczekuje', analyzing: 'przetwarzanie', done: 'gotowe', error: 'błąd',
};

export const errorLabel: Record<BulkErrorReason, string> = {
  over_limit: 'poza limitem pakietu — nie przetworzono',
  unreadable_scan: 'nieczytelny skan',
  protected_pdf: 'zabezpieczony lub uszkodzony PDF',
  // One stored reason covers both cases (a separate one needs a database change), so the text names both.
  bad_format: 'nie udało się odczytać pliku albo upewnić się, że usunęliśmy imię i nazwisko — nic nie wysłaliśmy do analizy AI, a miejsce wróciło do pakietu. Jeśli plik otwiera się poprawnie, dodaj kandydata i jego CV ręcznie i sprawdź tekst przed analizą',
  too_large: 'plik, obraz lub tekst CV za duży (max 4 MB, 25 mln pikseli, 100 000 znaków)',
  ocr_timeout: 'odczyt skanu trwał za długo — wgraj CV jako tekstowy PDF lub DOCX',
  no_text: 'brak tekstu w pliku',
  duplicate: 'duplikat kandydata w tej rekrutacji',
  not_uploaded: 'plik nie został wysłany',
  analysis_failed: 'analiza AI nie powiodła się (miejsce wróciło do pakietu)',
  not_eligible: 'nie można uruchomić analizy (rekrutacja lub stanowisko zmienione)',
};

export const groupLabel: Record<BulkGroup, string> = {
  passed: 'Przeszli sito', review: 'Do decyzji rekrutera', rejected: 'Nie spełniają kryteriów',
};

/** Currency of a saved group; computed by groupAnalysisState in lib/screening-report.ts. */
export type GroupAnalysisState = 'current' | 'unreviewed' | 'stale';
/** One wording for every place that lists saved groups (recruitment page, batch progress, report, CSV). */
export const groupStateNotice: Record<Exclude<GroupAnalysisState, 'current'>, string> = {
  stale: 'Wynik nieaktualny — wymaga ponownej analizy',
  unreviewed: 'Wynik aktualny — punkty pokażemy po sprawdzeniu przez człowieka',
};

/** PostgreSQL move_preselection_group returns timestamptz only after it records the change.
 * A transport-level success with null/malformed data is not proof of a saved move. */
export function groupMoveConfirmed(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return false;
  const [, y, m, d, h, min, s, zone] = match;
  const year = Number(y), month = Number(m), day = Number(d);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (!days || day < 1 || day > days || Number(h) > 23 || Number(min) > 59 || Number(s) > 59) return false;
  if (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59)) return false;
  return Number.isFinite(Date.parse(value));
}

export type BulkFileErrorReason = Exclude<BulkErrorReason, 'over_limit' | 'duplicate' | 'not_uploaded' | 'analysis_failed' | 'not_eligible'>;

/** OCR could not finish within the time left for this file. */
export class OcrTimeoutError extends Error {
  constructor() { super('ocr_timeout'); this.name = 'OcrTimeoutError'; }
}
export class BulkIntakeError extends Error {
  readonly reason: BulkFileErrorReason;
  constructor(reason: BulkFileErrorReason) {
    super(reason);
    this.reason = reason;
  }
}

// A match starts only at the beginning of a run (lookbehind) and parts are bounded: linear on crafted input.
const EMAIL = /(?<![A-Z0-9._%+-])[A-Z0-9._%+-]{1,256}@[A-Z0-9.-]{1,253}\.[A-Z]{2,24}\b/i;
const INTL_PHONE = /(?<![\d+])(?:\+|00)(?!48)[1-9]\d{0,3}(?:[ \t.\-\u2010-\u2015\u2212]?\(?\d{1,4}\)?){2,6}(?!\d)/g;
// Separators are spaces, tabs, dots or (Unicode) hyphens on the same line: a number never takes digits
// from the next line. S is the separator class.
const S = '[ \\t.\\-\\u2010-\\u2015\\u2212]';
const PHONE = new RegExp(`(?<![\\d+])(?:\\+|00)?(?:48${S}?)?(?:\\(?\\d{2,3}\\)?${S}?)?\\d{3}${S}?\\d{2,3}${S}?\\d{2,3}(?!\\d)`, 'g');
const HEADING = /\b(?:cv|curriculum|vitae|życiorys|zyciorys|resume|résumé|dane|kontakt|osobowe|profil|o mnie|doświadczenie|wykształcenie|umiejętności|telefon|e-?mail|adres|stanowisko|kandydat)\b/i;
const NAME_WORD = /^[A-ZĄĆĘŁŃÓŚŹŻ][a-ząćęłńóśźż]+(?:-[A-ZĄĆĘŁŃÓŚŹŻ][a-ząćęłńóśźż]+)?$/;
const UPPER_WORD = /^[A-ZĄĆĘŁŃÓŚŹŻ]{2,}(?:-[A-ZĄĆĘŁŃÓŚŹŻ]{2,})?$/;
// Common job-title and seniority words (PL/EN), used by isHeadline below. Taking a headline such as
// "Java Developer" as the name would leave the real name unredacted and strip these words from the
// whole CV. Many are also surnames or first names, so one such word never makes a line a headline.
const JOB_WORDS = new Set(`developer programista programistka inżynier inzynier engineer manager menedżer menadżer menedzer
kierownik kierowniczka specjalista specjalistka specialist analityk analityczka analyst konsultant konsultantka consultant
asystent asystentka assistant dyrektor dyrektorka director prezes księgowy księgowa ksiegowy ksiegowa accountant handlowiec
przedstawiciel przedstawicielka sprzedawca sprzedawczyni sprzedaży sprzedazy sales koordynator koordynatorka coordinator
architekt architektka architect tester testerka administrator administratorka technik operator operatorka magazynier
magazynierka kierowca liderka leader lead head team senior junior mid regular principal staff java python javascript
typescript frontend front-end backend back-end fullstack full-stack devops designer projektant projektantka graficzka
recruiter rekruter rekruterka hr marketing account product project owner scrum master data scientist officer nauczyciel
nauczycielka pielęgniarka pielegniarka lekarz lekarka praktykant praktykantka stażysta stażystka stazysta stazystka student
studentka absolwent absolwentka customer service obsługi obslugi klienta specjalistów pracownik pracowniczka logistyk
logistyczka ekonomista ekonomistka prawnik prawniczka radca adwokat fizjoterapeuta fizjoterapeutka mechanik elektryk
spawacz monter monterka ślusarz slusarz kucharka kelnerka barista recepcjonista recepcjonistka
doradca doradczyni opiekun opiekunka ekspedient ekspedientka chef sous zespołu zespolu komputerowy
finansowy finansowa handlowy handlowa grafik kucharz kelner lider office biura
budowy budownictwa zarządu zarzadu medyczny medyczna logistyki projektu produkcji magazynu kadr płac plac
ds. ds nurse software web mobile executive representative główny główna glowny glowna starszy
starsza młodszy młodsza mlodszy mlodsza samodzielny samodzielna dyplomowany dyplomowana zmiany`.split(/\s+/));
const isJobWord = (w: string) => JOB_WORDS.has(w.toLowerCase());
// A headline has at least two job words ("Java Developer", "Kierownik Sprzedaży", "Head Chef").
// One job word is not enough: it is often a surname or a first name ("Jan Ślusarz", "Ślusarz Jan",
// "Junior Silva"), and such a real name must win over later lines (cities, schools, headings).
const isHeadline = (words: string[]) => words.filter(isJobWord).length >= 2;
const titleCase = (w: string) => w.split('-').map(p => p.charAt(0) + p.slice(1).toLowerCase()).join('-');

export function detectEmail(text: string) {
  const match = text.match(EMAIL)?.[0]?.toLowerCase();
  return match && match.length <= 254 ? match : null;
}

/** Polish-first phone detection; returns +48XXXXXXXXX or an international +digits number. */
export function detectPhone(text: string) {
  // Repeated horizontal spacing ('+48  500  123  456') reads as one space; line breaks stay.
  text = text.replace(/[ \t]{2,}/g, ' ');
  // Non-Polish international numbers first (+44 7700 900123, +49 151 12345678): the Polish-shaped pattern below would cut
  // them. Separators never cross a line break, so a year on the next line is not glued to the number.
  for (const match of Array.from(text.matchAll(INTL_PHONE))) {
    const intl = match[0].replace(/\D/g, '').replace(/^00/, '');
    if (intl.length >= 10 && intl.length <= 15) return '+' + intl;
  }
  for (const match of Array.from(text.matchAll(PHONE))) {
    const raw = match[0];
    const digits = raw.replace(/\D/g, '');
    // Skip dates, postal codes and identifiers (e.g. PESEL has 11 digits without a prefix).
    if (/^\d{4}[.-]\d{2}[.-]\d{2}$/.test(raw.trim())) continue;
    if (/^(?:\+|00)/.test(raw)) {
      const intl = digits.replace(/^00/, '');
      if (intl.length >= 10 && intl.length <= 15) return '+' + intl;
      continue;
    }
    if (digits.length === 11 && digits.startsWith('48')) return '+' + digits;
    if (digits.length === 9 && /^[4-9]/.test(digits)) return '+48' + digits;
  }
  return null;
}

/** First line that looks like "Imię Nazwisko" (2-3 capitalised words) in the top of the CV; `skip` drops lines that are something else. */
export function detectName(text: string, skip?: (line: string) => boolean): { first: string; last: string } | null {
  const lines = text.split('\n').map(l => l.replace(/[|•·,;:]+/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 15);
  // A name-like line that is not a headline wins; a headline is used only when no other name-like
  // line exists (e.g. a first name that is also a job word, such as Junior).
  let fallback: { first: string; last: string } | null = null;
  for (const line of lines) {
    if (HEADING.test(line) || /\d|@/.test(line) || skip?.(line)) continue;
    const words = line.split(' ');
    if (words.length < 2 || words.length > 3) continue;
    const normalized = words.every(w => UPPER_WORD.test(w)) ? words.map(titleCase) : words;
    if (!normalized.every(w => NAME_WORD.test(w))) continue;
    const candidate = { first: normalized[0], last: normalized.slice(1).join(' ') };
    // A headline has at least two job words; see isHeadline.
    if (!isHeadline(normalized)) return candidate;
    fallback ??= candidate;
  }
  return fallback;
}

export type BulkExtraction = {
  first_name: string; last_name: string; email: string | null; phone: string | null;
  source_text: string; redacted_text: string; name_detected: boolean; ocr_used: boolean;
};

/** Fail closed if a detected name survives automatic redaction.
 * Contacts have separate detectors, but a partial name replacement must also
 * block unattended bulk intake before any text is sent to an AI provider.
 */
function unredactedCandidateName(redacted: string, candidate: { first: string; last: string }) {
  const fragments = [...partsOf(candidate), candidate.last, ...partsOf(candidate).slice(1).flatMap(part => part.includes(' ') ? [] : part.split(/[\-’']+/)).filter(part => part.length >= 3)];
  return fragments.some(fragment => {
    const escaped = fragment.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&');
    return new RegExp('(?<![\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])', 'iu').test(redacted);
  });
}

const OTHER_DATA = new RegExp("[^\\p{L}\\p{M} .'’-]| [-–—] ", 'u');
const MAX_NAME_PARTS = 60;

/** Candidate identity for the database; no name -> neutral placeholder with the file position. */
export function buildExtraction(text: string, position: number, ocrUsed: boolean,
  redact: (text: string, names: string[]) => string): BulkExtraction {
  // Same normalisation as the redactor: digits or names split by invisible characters, Unicode
  // hyphens or non-breaking spaces must be found and redacted.
  // The normalisation drops a soft hyphen, but at the end or the start of a line it says that a word is broken.
  text = normalizeForRedaction(text.replace(/\u00AD(?=[ \t]*\n)|(?<=\n[ \t]{0,20})\u00AD/g, '-')).replace(/[\u2010\u2212]/g, '-');
  const email = detectEmail(text);
  const phone = detectPhone(text);
  const isPlainWord = (word: string) => isJobWord(word) || HEADING.test(word);
  const wordsOf = (n: PersonName) => [n.first, ...n.last.split(' ')];
  const inEmail = (n: PersonName) => !!email && n.last.toLowerCase().split(/[\s-]+/).some(part => {
    const ascii = part.replace(/ł/g, 'l').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return ascii.length >= 3 && email.split('@')[0].includes(ascii);
  });
  // What the CV says above its first section describes the candidate. A later section may name a referee, an employer or a
  // skill: such a name is removed from the text, but it is not the candidate's when the header has one.
  const joined = joinBrokenSurnames(text, isPlainWord);
  const { head, later, references } = splitHeader(joined.text);
  const labelled = labelledNames(joined.text, isPlainWord);
  const known = headerNames(head, isPlainWord);
  // "Xymena Qwerty Specjalista ds. sprzedaży": the words before the job title.
  const startOf = (line: string) => {
    const list = line.split(OTHER_DATA)[0].trim().split(/\s+/);
    const title = list.findIndex(isPlainWord);
    return title < 0 ? list.join(' ') : title < 2 ? '' : list.slice(0, title).join(' ');
  };
  const plainIn = (part: string, skipped: PersonName[] = known.role) => {
    // "Opiekun: Anna Testowa" is not a line with the candidate's name.
    const lines = part.split('\n').filter(line => !skipped.some(n => lineOf(n, [line]) === 0 && wordsOf(n).every(word => line.toLowerCase().includes(word.toLowerCase())))).map(line => withoutParticles(withoutDegrees(line)));
    const notName = (line: string) => isThing(line) || isDataTitle(line);
    const whole = detectName(lines.join('\n'), notName);
    // "Xymena Qwerty, ul. Polna 5": other data or a job title follow the name in the first line. It wins with a job
    // headline below it ("Team Leader"), which would otherwise be taken for the name.
    const header = whole && !isHeadline(wordsOf(whole)) ? whole
      : detectName(startOf(lines.find(line => line.trim() && !HEADING.test(line)) ?? ''), notName) ?? whole;
    if (!header || wordsOf(header).some(word => LABEL_WORD.test(word))) return null;
    const names = [...labelled.own, ...known.names];
    // A job headline is only a fallback name: with a real name elsewhere it must not be cut out of the CV.
    if (names.length && isHeadline(wordsOf(header))) return null;
    // "Programista Jan Przykładowy" repeats a known name with a job title.
    if (names.some(n => wordsOf(header).every(word => wordsOf(n).includes(word) || isPlainWord(word)) && wordsOf(n).every(word => wordsOf(header).includes(word)))) return null;
    return withParticles(header, part.split('\n').map(withoutDegrees));
  };
  const firstLine = plainIn(head);
  // Another line of the header with the shape of a name; job titles, streets and institutions do not count.
  const other = firstLine && !isHeadline(wordsOf(firstLine)) && !isPlainWord(firstLine.first) ? plainIn(head, [...known.role, ...known.address, firstLine]) : null;
  const second = other && !wordsOf(other).some(word => isPlainWord(word) || wordsOf(firstLine!).includes(word)) ? other : null;
  const plain = firstLine && second && inEmail(second) && !inEmail(firstLine) ? second : firstLine;
  const headline = !!plain && isHeadline(wordsOf(plain));
  // With a sure name in the header, words of the later sections stay in the CV.
  const inHead = known.names.length > 0 || labelled.own.length > 0;
  const next = inHead ? null : headerNames(later, isPlainWord);
  const referees = inHead ? null : headerNames(references, isPlainWord);
  const below = inHead || (plain && !headline) || next?.names.length ? null : plainIn(later);
  const plainLater = below && !isHeadline(wordsOf(below)) ? below : null;
  const laterNames = [...(next?.names ?? []), ...(plainLater ? [plainLater] : [])];
  const candidates = [...labelled.own, ...(plain ? [plain] : []), ...known.names, ...known.address, ...labelled.others,
    ...laterNames, ...(next?.address ?? []), ...(referees?.names ?? []), ...(referees?.address ?? [])];
  // Identity: the name confirmed by the e-mail address, then a header line with a known first name (a label further down
  // may name somebody else), then the labelled name, then the header line with an unknown first name. A header that repeats
  // the labelled name leaves the word order to the label. Never a name from the references.
  const repeated = labelled.own[0] && known.names[0] && sameName(known.names[0], labelled.own[0]) ? labelled.own[0] : null;
  const inHeader = [...known.names, ...(plain && !headline ? [plain] : [])].filter(n => !labelled.own.some(other => sameName(n, other)));
  // "Opiekun kandydata: Anna Nowak" above "Jan Nowak" may share the surname in the e-mail, so such a person comes last.
  const confirmed = labelled.own.find(inEmail) ?? inHeader.find(n => !known.role.includes(n) && inEmail(n))
    ?? laterNames.find(n => inEmail(n) && !hasKnownFirstName({ first: '', last: n.last })) ?? inHeader.find(inEmail) ?? null;
  // "Opiekun: Anna Testowa" gives way to the candidate's own line or label.
  const ownLine = known.names.find(n => !known.inline.includes(n)) ?? null;
  const inlineOnly = (plain && !headline) || hasUnexplainedLine(head, isPlainWord) ? null : known.names[0];
  // "Xymena Qwerty" above "Maria Testowa": the first line has the shape of a name too, but so has "Obróbka Skrawaniem".
  // Neither an e-mail address nor a label decides, so a person has to: a wrong candidate must not be saved.
  const rival = known.names.find(n => !known.role.includes(n));
  if (!confirmed && !labelled.own.length && plain && !headline && rival && !sameName(plain, rival) && !isPlainWord(plain.first)
    && lineOf(plain, head.split('\n')) < lineOf(rival, head.split('\n'))) throw new BulkIntakeError('bad_format');
  // The same with two lines nobody recognised.
  if (!confirmed && !labelled.own.length && !rival && second) throw new BulkIntakeError('bad_format');
  const strong = confirmed ?? repeated ?? ownLine ?? labelled.own[0] ?? inlineOnly ?? null;
  // A name on its own line below the sections (two-column CVs) counts when the header holds nothing that could be one.
  const column = next?.names.find(n => startsWithFirstName(n) && (!next.inline.includes(n) || labelled.uncertain.some(other => sameName(n, other)))) ?? null;
  const name = strong ?? (plain && !headline ? plain : null) ?? column ?? labelled.uncertain[0] ?? plain;
  // An explicit third-party name label must not become the only candidate identity via the inline-header fallback.
  // The same person on a standalone line or in an own label may still be the candidate.
  if (name && labelled.others.some(n => sameName(n, name)) && known.role.some(n => sameName(n, name))
    && !labelled.own.some(n => sameName(n, name)) && !known.names.some(n => !known.role.includes(n) && sameName(n, name))) {
    throw new BulkIntakeError('bad_format');
  }
  const found = !!strong || (!!plain && !headline) || (!!column && !hasUnexplainedLine(head, isPlainWord));
  const sure = !!strong;
  // The name we would save reads like a job title ("Truck Driver") and nothing confirms it.
  const titled = !confirmed && !!name && !hasKnownFirstName(name) && isTitleName(name, isPlainWord);
  // A labelled name already has its order; otherwise the e-mail address may confirm it.
  const ordered = name && !labelled.own.includes(name) ? orderByEmail(name, email) : name;
  const first = ordered?.first ?? 'Kandydat';
  const last = ordered?.last ?? `nr ${position}`;
  // Every possible name is removed, not only the one used as the identity.
  const all = [...candidates.flatMap(partsOf), ...labelled.parts, ...known.parts, ...(plain ? restOfSurname(head, plain, isPlainWord) : []), ...(next?.parts ?? []), ...(referees?.parts ?? [])];
  const names = Array.from(new Set([...all, ...joined.halvesOf(all)]));
  // Every name is searched for in the whole text; no real CV has this many, so a crafted file stops here.
  if (names.length > MAX_NAME_PARTS || labelHoldsName(joined.text, names, isPlainWord)
    || leavesTitleSurname(joined.text, names, email, isPlainWord)
    // The header line taken for the name may be a job title, with the real name next to other data in another line.
    || ((!sure || titled) && headerHidesName(head, strong ?? (plain && !headline ? plain : null), !!(email || phone), names, isPlainWord))
    // "Kandydat: Truck Driver" above "Brajan Kowalski": a job title must not be saved as the candidate.
    || (titled && !!strong && !!plain && !headline && !sameName(plain, strong))
    // Something was read as a name, but it is not the candidate we would save.
    || (!name && (known.names.length || labelled.own.length))
    || (labelled.nameless && !(name && wordsOf(name).some(word => labelled.parts.some(part => part.toLowerCase() === word.toLowerCase()))))) throw new BulkIntakeError('bad_format');
  const redacted = redact(text, names);
  // Detection and redaction must never drift apart: the approved text goes to the AI provider without
  // a human check, so a phone, an e-mail or a possible name still visible after redaction stops the file.
  // Normalise provider-bound text again: invisible characters introduced by
  // a failed redactor must not hide a residual name, telephone or e-mail.
  const inspected = normalizeForRedaction(redacted);
  // Our own markers are not a leftover name, even when the name is "Dane".
  const words = withoutMarkers(inspected, ' [#] ');
  if (detectPhone(inspected) || detectEmail(inspected) || candidates.some(n => unredactedCandidateName(words, n)) || labelled.parts.some(part => unredactedCandidateName(words, { first: part, last: part }))
    || mayHoldName(inspected, { found, sure, contact: !!(email || phone), isPlainWord })) {
    throw new BulkIntakeError('bad_format');
  }
  return {
    first_name: first.slice(0, 100), last_name: last.slice(0, 100), email, phone,
    source_text: text, redacted_text: redacted, name_detected: !!name, ocr_used: ocrUsed,
  };
}

export type BulkFileMeta = { name: string; kind: BulkFileKind; size: number };

export function validateBatchFiles(files: BulkFileMeta[]) {
  if (!Array.isArray(files) || files.length < 1) throw new Error('Wybierz co najmniej jeden plik CV.');
  if (files.length > BULK_MAX_FILES) throw new Error(`Jedna paczka może mieć maksymalnie ${BULK_MAX_FILES} plików.`);
  return files.map(f => ({ name: displayFileName(String(f.name ?? '')), kind: bulkFileKind(String(f.name ?? '')),
    size: Math.max(0, Math.min(Number.isFinite(f.size) ? Math.floor(f.size) : 0, 2_147_483_647)) }));
}

/** Validate both RPC envelopes before handing upload IDs to the browser.
 * A partial status read must not silently skip files and close their held slots.
 * No CV content is inspected; only registration metadata is compared.
 */
export type VerifiedBulkRegistration = {
  batchId: string; reserved: number; overLimit: number; items: { id: string; position: number }[];
};
export function verifyBulkRegistration(created: unknown, status: unknown, recruitmentId: string, files: BulkFileMeta[]): VerifiedBulkRegistration | null {
  const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const isUuid = (value: unknown): value is string =>
    typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  if (!record(created) || !record(status) || !record(status.batch) || !Array.isArray(status.items)) return null;
  const batch = status.batch;
  const reserved = created.reserved_slots, overLimit = created.over_limit;
  if (!isUuid(created.batch_id) || !isUuid(batch.id) || !isUuid(batch.recruitment_id) ||
    batch.id.toLowerCase() !== created.batch_id.toLowerCase() ||
    batch.recruitment_id.toLowerCase() !== recruitmentId.toLowerCase() ||
    !Number.isInteger(reserved) || (reserved as number) < 0 || (reserved as number) > files.length ||
    overLimit !== files.length - (reserved as number) ||
    batch.declared_files !== files.length || batch.reserved_slots !== reserved ||
    status.items.length !== files.length) return null;

  const positions = new Set<number>(), ids = new Set<string>();
  const items: { id: string; position: number }[] = [];
  for (const entry of status.items) {
    if (!record(entry) || !isUuid(entry.id) || !Number.isInteger(entry.position)) return null;
    const position = entry.position as number;
    if (position < 1 || position > files.length || positions.has(position) || ids.has(entry.id.toLowerCase())) return null;
    const file = files[position - 1];
    if (entry.file_name !== file.name || entry.file_kind !== file.kind) return null;
    positions.add(position);
    ids.add(entry.id.toLowerCase());
    items.push({ id: entry.id, position });
  }
  return { batchId: created.batch_id, reserved: reserved as number, overLimit: overLimit as number, items };
}

export type BulkPricing = { input_per_mtok: string; cached_input_per_mtok: string; output_per_mtok: string; currency: string; version: string };

const decimal = (value: string | undefined) => value && /^\d{1,6}(?:\.\d{1,6})?$/.test(value.trim()) ? value.trim() : null;
/** Provider list prices per 1M tokens, from configuration (never hard-coded guesses). */
export function bulkPricing(env: Record<string, string | undefined> = process.env): BulkPricing | null {
  const input = decimal(env.CV_AI_PRICE_INPUT_PER_MTOK), output = decimal(env.CV_AI_PRICE_OUTPUT_PER_MTOK);
  if (!input || !output) return null;
  const currency = /^[A-Z]{3}$/.test(env.CV_AI_PRICE_CURRENCY ?? '') ? env.CV_AI_PRICE_CURRENCY! : 'USD';
  return { input_per_mtok: input, output_per_mtok: output, cached_input_per_mtok: decimal(env.CV_AI_PRICE_CACHED_INPUT_PER_MTOK) ?? input,
    currency, version: (env.CV_AI_PRICE_VERSION ?? 'env').slice(0, 80) };
}

export type BulkNotify = {
  batch_id: string; recruitment_id: string; company_id: string; email: string | null; recruitment_name: string | null;
  files: number; done: number; errors: number; passed: number; review: number; rejected: number;
};

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** Batch summary e-mail. Counts only: no candidate names or CV content leave the app. */
export function bulkEmail(n: BulkNotify, origin: string) {
  const link = `${origin}/dashboard/${n.company_id}/recruitments/${n.recruitment_id}/bulk/${n.batch_id}`;
  const subject = `SkillCheck: paczka CV gotowa (${n.done} z ${n.files})`;
  const lines = [
    `Zakończyliśmy przetwarzanie paczki CV w rekrutacji „${n.recruitment_name ?? ''}”.`, '',
    `Pliki w paczce: ${n.files}`, `Przeanalizowane CV: ${n.done}`, `Przeszli sito: ${n.passed}`,
    `Do decyzji rekrutera: ${n.review}`, `Nie spełniają kryteriów: ${n.rejected}`, `Błędy i pliki poza limitem: ${n.errors}`, '',
    `Wyniki: ${link}`, '',
    'Podział na grupy to propozycja systemu. Ostateczną decyzję o każdym kandydacie podejmuje rekruter.',
  ];
  const html = `<p>${lines.filter(l => l && !l.startsWith('Wyniki:')).map(esc).join('<br>')}</p><p><a href="${esc(link)}">Otwórz wyniki paczki</a></p>`;
  return { subject, text: lines.join('\n'), html, link };
}

export function bulkMailEnabled(env: Record<string, string | undefined> = process.env) {
  return env.CV_BULK_MAIL_ENABLED === 'true' && Boolean(env.RESEND_API_KEY);
}

export async function sendBulkEmail(n: BulkNotify, origin: string, apiKey: string, fetcher: typeof fetch = fetch) {
  if (!n.email) return 'skipped' as const;
  const mail = bulkEmail(n, origin);
  const response = await fetcher('https://api.resend.com/emails', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', 'idempotency-key': `cv-bulk-${n.batch_id}` },
    body: JSON.stringify({ from: 'SkillCheck <pomoc@skillcheck.pl>', to: [n.email], subject: mail.subject, text: mail.text, html: mail.html }),
  });
  return response.ok ? 'sent' as const : 'failed' as const;
}
