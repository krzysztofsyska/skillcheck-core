# R3 — audyt odbioru issue #338 (SC-ASSESSMENT-ACCOUNTS), 19.12.2026

Zadanie SC-016r, krok R3 z `docs/ROADMAP.md`. Audyt tylko do odczytu: dla każdego kryterium z treści
issue #338 wskazuje test (plik i nazwa), skrypt npm, który uruchamia go w CI, oraz PR z dowodem. Jeśli
dowodu brakuje, wiersz jest oznaczony jako LUKA. Kodu aplikacji, bazy, migracji i uprawnień nie
zmieniano. Preview ani produkcji nie dotykano. Płatnego AI nie użyto. Issue #338 nie jest zamykane.

Format i dowody dla Assessment Center (AC) nie są powtarzane: szczegółowa macierz dla issue #276 jest w
`docs/checks/sc016p-ac-acceptance-matrix-2026-12-19.md` (PR #689). Ten dokument wiąże je z kryteriami
#338 i dokłada Weryfikację (test kompetencji, reguła R1).

**Wynik w skrócie: 15 wierszy PASS, 3 wiersze LUKA (żadna nie jest dziurą w bezpieczeństwie).**
Luki to brak jednego testu (kandydat A kontra kandydat B w tej samej firmie), brak testu „dowodu
negatywnego” dla AC (kandydat AC nie ma żadnego ekranu) oraz niejasne brzmienie wymogu o „wspólnej bazie
Preview”. Szczegóły i propozycja poniżej.

## Treść kontraktu #338 (skrót)

Odbiór: uprawnienia sprawdzane po stronie serwera i bazy; izolacja firm; kandydat widzi wyłącznie swój
przydział i nie widzi klucza; oceny AC powiązane z rzeczywistymi przypisanymi osobami; jawne braki
dowodów w raporcie. Testy: jednostkowe, natywne DB/RLS, współbieżności, typecheck/build, HTTP/UI,
niezależny review dokładnego SHA. Bez zmian checkoutu, transakcji, sekretów, cen, produkcji, wspólnej
bazy Preview i kontaktu z prawdziwymi kandydatami. Nowa funkcja domyślnie wyłączona.

## Testy uruchomione w tej sesji (lokalnie, 19.12.2026, gałąź z `integration` f0e0317)

Jednorazowy PostgreSQL 16.15, pełny łańcuch migracji, dane syntetyczne, usunięty po testach.

| Polecenie | Wynik |
|---|---|
| `npm ci` | PASS |
| `npm run typecheck` | PASS |
| `npm run build` | PASS przy drugim uruchomieniu; pierwsze przerwane przez znany `SecurityFatalError` audytu zależności (bez zmian w kodzie między próbami) |
| `node --experimental-strip-types --test` na 10 plikach: `ac-session`, `ac-session-export`, `sc016o-pair-package-message`, `ac-package`, `assessment-center-pair`, `assessment-center-report`, `assessment-center-evaluation`, `competency-test`, `sc016e-live-package-gates`, `competency-broker-contract` | PASS 97/97 |
| `npm run test:ac-session-db` | PASS 74/74 |
| `npm run test:exercise-ai-auto-access-db` (zawiera `sc014a-…` i `competency-package-gate-…`) | PASS 23/23 |
| `npm run test:db` (zawiera `tenant-isolation-database`) | PASS 58/58 |
| `npm run test:ac-session-http` (po `npm run build`) | PASS 17/17 |
| `npm run test:ac-report-http` | PASS 13/13 |
| `node --experimental-strip-types --test --test-concurrency=1` na `competency-active-migration`, `competency-active-concurrency`, `competency-active-staff`, `assessment-center-active-database`, `assessment-center-active-concurrency` | PASS 35/35 |
| Testy na PostgreSQL 17 | NOT RUN lokalnie (robi to CI) |
| Grupy `sc014-b3` i `sc014-b2` (HTTPS z TLS do PostgreSQL, Redis, Chromium): `competency-broker-postgres`, `competency-broker-browser`, `competency-broker-security`, `competency-candidate-journey`, `competency-active-journey`, `competency-active-route`, `competency-attempt`, `competency-concurrency`, `competency-validation` | NOT RUN lokalnie (wymagają TLS, Redis i przeglądarki); dowód: CI, patrz niżej |
| Przejście w przeglądarce na Preview | NOT RUN w tej sesji (użyto wyników SC-016d, SC-016l, SC-016q) |

## Gdzie CI uruchamia te testy

- `.github/workflows/checks.yml` (push do `integration` i pull request): `npm run test:db`,
  `test:exercise-ai-auto-access-db`, `test:ac-session-db`, `test:assessments`, `test:ac-report-http`,
  `test:ac-session-http`, `npm run typecheck`, `npm run build`. Bez filtra ścieżek.
- `.github/workflows/sc19-migrations.yml` (filtr `supabase/migrations/**` i pokrewne): `competency-active-*`,
  `assessment-center-active-*`, `ac-session-database`, `ac-session-concurrency`.
- `.github/workflows/sc014-b3.yml` i `sc014-b2.yml` (filtr ścieżek plików testu kompetencji, plus push do
  `integration`): broker kandydata na prawdziwym HTTPS i PostgreSQL, przeglądarka, `competency-attempt`,
  `competency-concurrency`, `competency-validation`, `competency-withdrawal*`, `competency-retention`.
- Czy te kontrole są „wymagane” w regułach gałęzi — nie sprawdzałem (ustawienia repozytorium są poza
  zakresem). Wynik CI każdego z PR-ów w tabeli poniżej też nie był tu czytany osobno; opieram się na
  werdykcie niezależnego review i scaleniu.

Skróty plików: `ac-db` = `tests/ac-session-database.test.mjs`, `ac-conc` = `tests/ac-session-concurrency.test.mjs`,
`ac-http` = `tests/ac-session-http.test.mjs`, `ac-2nd-http` = `tests/ac-session-second-attempt-http.test.mjs`,
`016a` = `tests/sc016a-ac-end-to-end-database.test.mjs`, `014a` = `tests/sc014a-competency-end-to-end-database.test.mjs`,
`ac-act` = `tests/assessment-center-active-database.test.mjs`, `ti` = `tests/tenant-isolation-database.test.mjs`,
`c-att` = `tests/competency-attempt.test.mjs`, `c-bp` = `tests/competency-broker-postgres.test.mjs`.

## Macierz kryteriów #338

W = Weryfikacja (test kompetencji, R1), AC = Assessment Center (R3).

### Kryteria odbioru

| # | Kryterium | Dowód (plik › test) i skrypt CI | PR | Stan |
|---|---|---|---|---|
| K1a | Uprawnienia po stronie serwera i bazy — W | Baza: `c-att` › „T1/T2 gateway-only EXECUTE; no direct tables or helper escalation” (czytelnik, obca osoba i obcy właściciel nie wydadzą dostępu); `tests/competency-active-staff.test.mjs` › „C3: only recruiters manage grants…”; `014a` (czytelnik i kandydat spoza listy dostają odmowę). Serwer: `competency-broker-contract` › „default route is inert…”, „CSRF, strict input shapes…”. CI: `test:exercise-ai-auto-access-db` (014a), `sc19-migrations` (active-staff), `sc014-b2/b3` (c-att, broker) | #639, #657 | PASS |
| K1b | Uprawnienia po stronie serwera i bazy — AC | Baza: `ac-db` › „foreign company, viewer and unknown ids cannot find, read or write anything in the session”, „a recruiter demoted to viewer cannot be assigned or write…”; `ac-act` › „only owner assigns; exact immutable AC revision, two current recruiters…”; `016a` › „assessor rule: owner and a current recruiter only…”. Serwer (prawdziwa strona Next): `ac-http` › „a foreign company, a foreign recruitment in the URL and a malformed payload never leak or half-render”; `ac-2nd-http` › „roles: a recruiter outside the pair gets no feedback or proof form…”. CI: `test:ac-session-db`, `test:ac-session-http` | #633, #689 | PASS |
| K2 | Izolacja firm (W i AC) | Cała baza: `ti` › „each role of company X sees only X rows…”, „RPC entry points refuse a foreign company for every role…”, „concurrent work of both companies from separate sessions never leaks across” (CI: `test:db`). W: `c-att` › „T2 cross-company definitions, reads and composite FK fail closed”; `c-bp` › „B3 real PostgreSQL two tenants, revocation and one-session isolation”. AC: `016a` › „no package: the owner of company A and company B get no session…”; `ac-db` › „foreign company, viewer…”; `tests/ac-assessor-names-database.test.mjs` › „inna firma: obca firma, obca i nieistniejąca rekrutacja…”. Dowód negatywny: `ti` › „negative proof: the blocked() helper really fails when a call reaches data” | #633, #657 | PASS |
| K3a | Kandydat nie widzi klucza (kryteriów, skali, oceny) — W | `c-att` (odzyskany stan nie zawiera pól `criteria`, `company_id`, `candidate_id`, `observations`, `score`, `submission_digest`); `c-bp` › „B3 real HTTPS → restricted PostgreSQL16: committed exchange/start/180min/draft/submit/receipt” (odpowiedź bez `criteria`); `competency-broker-contract` › „CSRF, strict input shapes, allowlisted in-progress/receipt projections” (`active.test.criteria` jest `undefined`); `tests/competency-broker-browser.test.mjs` (to samo w przeglądarce); `tests/competency-test.test.mjs` › widok kandydata bez kryteriów. CI: `sc014-b3`, `sc014-b2`, `test:assessments`/`test:competency` | #657 (łańcuch end-to-end), starsze PR-y B2/B3 | PASS |
| K3b | Kandydat widzi wyłącznie swój przydział — W | Dowód jest pośredni: link działa jako jednorazowy „bearer” przypisany do jednego dostępu (`competency-active-migration` › „C1: SQL shortlist gate, capability exchange…”: obce wydanie, wycofanie, rotacja, brak powtórzenia); izolacja między firmami w `c-bp`. **Nie znalazłem testu, w którym dwóch kandydatów tej samej firmy (lub tej samej rekrutacji) próbuje odczytać dane drugiego.** | — | LUKA (L1) |
| K3c | Kandydat AC widzi tylko swój przydział / nie widzi klucza — AC | Z konstrukcji: finalista AC nie ma konta ani ekranu. Pod `app/` i `app/api/` jedyne ścieżki AC to `/dashboard/…` (tylko zespół firmy); ścieżki dla kandydata (`/zadanie-kompetencyjne`, `/api/competency`) dotyczą wyłącznie testu kompetencji. Arkusze asesorów są w schemacie `private`, bez polityk RLS dla ról API (`ac-db` › „reviewed R16 signature, exact allowlist, four readers…”). **Brak testu, który to pilnuje jako dowód negatywny** (np. że żadna trasa kandydata nie zwraca danych sesji AC) | — | LUKA (L2) |
| K4 | Oceny AC powiązane z rzeczywiście przypisanymi osobami | `ac-db` › „one pair per finalist and stage through the R13 engine; only the owner assigns…” (ten sam człowiek dwa razy, czytelnik, osoba bez członkostwa: odmowa `42501`); ten sam plik, wątek „an assessor never sees…”: trzecia osoba spoza pary nie oddaje arkusza (`42501`) i nie czyta tabel; `ac-db` › „AC session assessors: only current recruiters…” (usunięty lub zdegradowany członek traci arkusz); `ac-act` › „definition → criteria/scales → immutable submissions → attributed evidence report…” (`authorId` w raporcie = przypisani asesorzy) i `update … first_assessor` odrzucone; `016a` › „both assessors work every stage of both finalists independently, reconcile and confirm”. CI: `test:ac-session-db`, `sc19-migrations` | #633, #637 | PASS |
| K5a | Jawne braki dowodów w raporcie — AC | `ac-db` › „report: both assessors per competency, agreed versus discrepant, first versus revised, "brak danych", no ranking or decision”; `tests/ac-session.test.mjs` › „#338: explicit evidence gaps per finalist…”; `tests/ac-session-export.test.mjs` › „#338: sekcja „Brak dowodu”…”; `tests/assessment-center-report.test.mjs` › „without observations no fabricated evidence, status or score”; `tests/assessment-center-report-http.test.mjs` › „insufficient_data stays "not enough data"…”, „no observation yet is "awaiting"…”; `ac-http` › „missing data stays "brak danych"…”. CI: `test:assessments`, `test:ac-session-db`, `test:ac-report-http`, `test:ac-session-http` | #633, #689, #692 | PASS |
| K5b | Jawne braki dowodów w raporcie — W | `014a` (sekcja „Test kompetencji” raportu kandydata: kryterium bez danych zostaje jawnym brakiem, w danych nie ma punktów, rankingu ani decyzji); `competency-active-staff` › „…the report separates evidence, declarations and gaps”; `tests/competency-test.test.mjs` › „zero known criteria never divide by zero or infer below”. CI: `test:exercise-ai-auto-access-db`, `sc19-migrations`, `test:assessments` | #657 | PASS |

### Rodzaje testów wymagane w #338

| # | Rodzaj | Dowód | Stan |
|---|---|---|---|
| T1 | Jednostkowe | `ac-session`, `ac-session-export`, `ac-package`, `assessment-center-*`, `competency-test`, `sc016o-pair-package-message` (grupa `test:assessments`, CI). Lokalnie 97/97 | PASS |
| T2 | Natywne DB/RLS | `test:ac-session-db` (lokalnie 74/74), `test:db` z `ti` (58/58), `test:exercise-ai-auto-access-db` (23/23), `competency-active-*` i `assessment-center-active-database` (35/35), `c-att` (CI `sc014-b2/b3`, lokalnie NOT RUN) | PASS |
| T3 | Współbieżność | `ac-conc` › „reconciliation is recorded once…”, „the tenth slot, the shortlist rule and the plan freeze serialize”; `ac-db` › „AC session concurrency: two assessors saving the same sheet at the same moment never lose or overwrite a sheet”, „…a second attempt cannot start while the first is open…”, „…parallel adds never exceed ten finalists…”; `assessment-center-active-concurrency`; `competency-active-concurrency` › „shortlist removal serializes against grant/use in both orders”, „duplicate starts/submits commit once and revoke wins after commit”; `competency-concurrency`; `c-bp` › „B3 real HTTPS concurrency…”. Lokalnie przeszły `ac-conc`, `ac-db`, `assessment-center-active-concurrency`, `competency-active-concurrency` | PASS |
| T4 | Typecheck / build | CI: `npm run typecheck` i `npm run build` w `checks.yml`, a także `sc014-b2/b3`. Lokalnie PASS (build przy drugim uruchomieniu) | PASS |
| T5 | HTTP/UI | AC: `ac-http` i `ac-2nd-http` (prawdziwy serwer Next, lokalnie 17/17), `ac-report-http` (13/13); ręczne przejścia na Preview: SC-016d (PR #659), SC-016l (PR #685), SC-016q (PR #692). W: `c-bp`, `competency-broker-browser`, `competency-candidate-journey` (CI `sc014-b3`; lokalnie NOT RUN) | PASS |
| T6 | Niezależny review dokładnego SHA | Dla każdego z PR-ów dowodowych ostatni komentarz z markerem `sc-review-verdict:v1` ma werdykt PASS i `head_sha` równy dzisiejszej głowie PR: #633 (4940a4f), #635 (efc59b2), #637 (6d997c1), #639 (2380bf6), #657 (96e181e), #659 (a9359fa), #689 (9e9a27a), #692 (6976df0) — sprawdzone przez API GitHub (komentarze i głowa PR), siedmiu znaków skrótu. Całość #338 jako jedna zmiana nie miała osobnego review — jest zbudowana z tych PR-ów | PASS |

### Ograniczenia z treści #338

| # | Wymóg | Dowód | Stan |
|---|---|---|---|
| N1 | Nowa funkcja domyślnie wyłączona | Broker kandydata (W): `COMPETENCY_BROKER_ENABLED` domyślnie brak, `competency-broker-contract` › „default route is inert even with a fully formed request, methods never become RPC” (503). Ekrany AC i testu kompetencji na produkcji zamknięte, dopóki sprzedaż na żywo nie jest włączona: `tests/sc016e-live-package-gates.test.mjs` › „SC-016f: on production the Assessment Center screens follow the live flag…”, „matrix production × live flag × package — usable exactly when sold AND paid” (CI: `test:stripe`). Stan przełącznika `SC19_LIVE_EXTENDED_PACKAGES_ENABLED` na produkcji w tej sesji nie był sprawdzany (brak dostępu); `docs/checks/sc016e-live-package-gates-2026-12-18.md` zapisuje go jako wyłączony. Na Preview AC jest włączone celowo (żeby go testować) | #670 (SC-016f) | PASS |
| N2 | Bez zmian checkoutu, transakcji, sekretów, cen, produkcji, kontaktu z kandydatami | Listy plików PR-ów (API GitHub): #633, #635, #657, #659, #689, #692 zmieniają tylko testy, `package.json` i dokumenty. #637 i #639 dodają po jednej migracji bramki pakietu (`supabase/migrations/20261127160000_r3_ac_pair_package_gate.sql`, `…170000_r7_competency_test_package_gate.sql`, z cofnięciem) i kod `lib/competency-*.ts`, `lib/exercise-ai-auto-access.ts`; żaden nie zmienia cen, pakietów ani checkoutu. Migracje na produkcji wymagają zgody właściciela — czy zostały zastosowane, w tej sesji nie sprawdzano | #637, #639 | PASS (dla repozytorium; stan produkcji NIE SPRAWDZANY) |
| N3 | Bez zmian „wspólnej bazy Preview” i blokady wspólnego Preview | Treść #338 jest starsza niż obecne `AGENTS.md`, które wyznacza osobną bazę Preview `skillcheck-preview` na dane testowe i mówi, że agenci używają jej do logowań i raportów. PR-y #637 i #639 dopisały migracje do `supabase/preview-migrations.txt`, a przejścia SC-016d/l/q były robione na tej bazie, na danych fikcyjnych. Z repozytorium nie da się rozstrzygnąć, czy zapis „blokada wspólnego Preview” z #338 nadal obowiązuje w tym brzmieniu | #637, #639, #659, #692 | LUKA (L3, do wyjaśnienia) |

## Luki

- **L1 — kandydat A kontra kandydat B (W).** Brak testu, który dla dwóch kandydatów tej samej firmy
  sprawdza, że sesja kandydata A nie odczyta ani nie zapisze podejścia B. Baza i broker wiążą sesję z jednym
  dostępem, więc ryzyko jest niskie, ale kontrakt mówi „wyłącznie swój przydział”, a test pokazuje to tylko
  między firmami. Propozycja: jeden test w `tests/competency-broker-postgres.test.mjs` (dwóch kandydatów, jedna
  firma, jedna rekrutacja), bez zmian w kodzie aplikacji.
- **L2 — brak dowodu negatywnego dla AC.** Finalista AC nie ma ekranu ani konta (sprawdzone: brak ścieżek
  poza `/dashboard`), więc „kandydat nie widzi klucza” jest spełnione z konstrukcji. Nie ma jednak testu,
  który by to pilnował, gdyby ktoś w przyszłości dodał trasę dla kandydata. Propozycja: test odczytujący listę
  tras `app/` i potwierdzający, że żadna trasa spoza `/dashboard` nie czyta tabel `ac_*`, albo wpis w kontrakcie
  `docs/sc-ac-session-276.md` jako świadoma decyzja.
- **L3 — wymóg o „wspólnej bazie Preview”.** Do rozstrzygnięcia przez właściciela #338 i niezależnego
  recenzenta: czy ten zapis został zastąpiony przez `AGENTS.md` (osobna baza `skillcheck-preview`), czy wymaga
  osobnego dowodu. Nie jest to zadanie dla kodu.

## Uwagi, które nie są lukami

- **Korekta do SC-016p.** Test współbieżności „two assessors saving the same sheet at the same moment…” jest w
  `tests/ac-session-database.test.mjs` (wiersz 594), nie w `ac-session-concurrency.test.mjs`, jak podaje skrót
  `ac-conc` w `sc016p-ac-acceptance-matrix-2026-12-19.md` przy K9. Dowód istnieje i przechodzi; zmienia się
  tylko wskazanie pliku. Tamtego dokumentu nie edytowałem.
- **Część testów W działa w CI tylko dla zmian w ich ścieżkach.** `sc014-b3` i `sc014-b2` mają filtr ścieżek (plus
  push do `integration`). Testy bazy `competency-active-*` i `ac-session-*` działają także przez `sc19-migrations`
  przy zmianie migracji. To jest zgodne z obecną konfiguracją CI, ale znaczy, że dowód z CI dla brokera kandydata
  pochodzi z uruchomień przy PR-ach dotykających tych plików i z push do `integration`.
- **Weryfikacja na Preview z prawdziwym AI** (krok 3a w `sc014a-competency-end-to-end-2026-12-18.md`) nadal czeka
  na klucz dostawcy AI (decyzja właściciela). Kryteria #338 są pokryte testami z atrapą dostawcy; kliknięcie w
  przeglądarce przeszło dla AC (SC-016d/l/q), a dla W według `docs/checks/sc014a-…` przejście na Preview z
  26.11.2026 — tego przejścia w tej sesji nie powtarzałem.
- **Płatności na żywo** (R7) są poza #338; zostają do osobnego odbioru.
- #639 zmieniło też `docs/DECYZJE.md`; treści zapisu nie oceniałem.

## Czy #338 można uznać za zakończone?

**Co do istoty — tak, z trzema zastrzeżeniami.** Każde z pięciu kryteriów odbioru ma dowód w testach, które
w CI uruchamiają się bez ręcznego startu, a wszystkie PR-y dowodowe mają PASS niezależnego review na swoim
końcowym SHA. Żadna luka nie wskazuje, że dane kandydata lub firmy mogą wyciec.

Decyzja należy do właściciela #338 i do niezależnej sesji recenzenta, która nie pisała tego audytu. Żeby
zamknąć issue bez zastrzeżeń, wystarczy: (1) dopisać test L1 (mała zmiana w teście), (2) zdecydować, czy L2
rozwiązać testem, czy zapisem w kontrakcie, (3) wyjaśnić L3. Ja issue nie zamykam, a ten dokument wymaga
własnego, niezależnego review.

## Czego ten dokument nie dowodzi

- Nie powtarza przejść na Preview ani nie ocenia wyniku CI poszczególnych PR-ów osobno.
- Testy na PostgreSQL 17 oraz grupy `sc014-b2/b3` (TLS, Redis, przeglądarka) — NOT RUN lokalnie.
- Stanu produkcji (migracje #637 i #639, przełącznik sprzedaży na żywo) — brak dostępu, nie sprawdzano.
- Reguł gałęzi i tego, które kontrole CI są wymagane.
