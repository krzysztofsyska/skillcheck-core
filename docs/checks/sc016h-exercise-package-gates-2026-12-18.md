# SC-016h — czy definicje zadań i obserwacje rekrutera są objęte płatnym pakietem (18.12.2026)

ROADMAP: R3 „Powiązanie z kontami firm, uprawnieniami i kupionym pakietem”. Ciąg dalszy audytu
SC-016e (`docs/checks/sc016e-live-package-gates-2026-12-18.md`), który zostawił tę kwestię poza
zakresem; poprawka SC-016f (PR #670) tych plików nie dotykała.
Audyt offline: bez sieci, bez sekretów, bez bazy, tylko kod z `integration` (commit `fe8aa85`).

## Po ludzku

**Nie ma przypadkowej dziury w bezpieczeństwie. Jest za to niejasność, którą rozstrzyga właściciel.**

- Tworzenie i zapis definicji zadań, zapis obserwacji rekrutera oraz propozycje AI **nie sprawdzają
  pakietu** ani w aplikacji, ani w bazie. Działają dla każdej firmy, także na produkcji, także
  bez żadnego zakupu (FREE). Pilnują ich tylko: logowanie, rola (właściciel lub rekruter),
  przynależność do firmy, otwarta rekrutacja i — dla AI — przełącznik `EXERCISE_AI_ENABLED`.
- Izolacja firm jest szczelna: firma A nie zapisze ani nie odczyta zadań i obserwacji firmy B
  (testy bazy, niżej).
- Nie wiemy, czy to błąd, bo **dokumenty są niespójne**. Cennik (`docs/cennik-2026-11-02.md`,
  tabela pakietów) wpisuje „Zadania praktyczne” tylko do ASSESSMENT CENTER, a ten sam cennik w
  części „Co działa dziś naprawdę” zalicza „ćwiczenia i obserwacje prowadzone przez rekrutera” do
  „całej PRESELEKCJI i FREE”. Ta druga część to opis stanu, a nie decyzja o bramce; żadnej decyzji
  właściciela w `docs/DECYZJE.md` o tym nie ma.
- **Dziś nikt nie jest poszkodowany**: nic nie wskazuje, żeby klient płacił za coś, co dostają za
  darmo inni — AC obiecuje „zadania praktyczne … i sesję Assessment Center”, a sesja AC i test
  kompetencji są (po SC-016f) za pakietem i flagą sprzedaży. Rekruter bez pakietu może
  jednak ułożyć definicję zadania i zapisać obserwację, których sam test ani sesja nie wydadzą.
- **Wniosek**: nie zmieniać nic, dopóki właściciel nie powie, czy te funkcje są częścią
  PRESELEKCJI/FREE (wtedy brak bramki jest poprawny), czy zostają dla płatnych pakietów (wtedy
  osobne zadanie L3 niżej). Pytanie TAK/NIE do właściciela jest na końcu.

## Ustalenia (z dowodami)

| # | Co sprawdzono | Wynik | Dowód (plik:linia) | Test, który to pokazuje |
|---|---|---|---|---|
| 1 | Akcja zapisu definicji zadania | Brak bramki środowiska, flagi sprzedaży i pakietu. Tylko rola: `canEdit` (właściciel lub rekruter) i sprawdzenie, że rekrutacja należy do firmy | `app/dashboard/[companyId]/recruitments/[recruitmentId]/exercise-actions.ts:11-12, 16-20, 23` | `tests/sc016h-exercise-package-gates.test.mjs` (testy 1 i 2) |
| 2 | Akcja zapisu obserwacji | Jak wyżej; rubryka czytana z filtrem firmy i rekrutacji; błąd `42501` → „Nie masz uprawnień do tej oceny.” | `…/exercise-observation-actions.ts:9-10, 12-14, 18, 22` | testy 1 i 2 |
| 3 | RPC `save_exercise_definition` | Wymaga uwierzytelnienia, `private.has_company_access(…, true)` (zapis = właściciel lub rekruter), otwartej rekrutacji i stanowiska nieoarchiwizowanego, aktualnej wersji; **brak** `PT402` i `sc19_commerce.entitlements` | `supabase/migrations/20261107164219_exercise_ai_revision_workflow.sql:19, 24-26, 29-30, 33` (ostatnia definicja; pierwotna: `20261002000300_exercise_definitions.sql:97-138`) | test 3 |
| 4 | RPC `save_exercise_observations` | Jak wyżej (zapis wymaga roli rekrutera, zgłoszenie otwarte, rubryka z tej samej firmy i rekrutacji); **brak** bramki pakietu | `supabase/migrations/20261004000100_exercise_observations.sql:32-60` | test 3 |
| 5 | Ekrany definicji i obserwacji | Bez bramki pakietu. Za bramką SC-016f (`competencyScreenAccess`) jest tylko sekcja „Oddane testy kompetencji” na liście zadań zgłoszenia | `…/exercises/page.tsx`, `…/exercises/new/page.tsx`, `…/exercises/[exerciseId]/page.tsx`, `…/applications/[applicationId]/exercises/page.tsx:16-20` | test 5 |
| 6 | Propozycje AI (`exercise-ai-actions.ts`, `exercise-generation-action.ts`, `exercise-ai-auto-release-action.ts`) | Tylko przełącznik `EXERCISE_AI_ENABLED==='true'` (domyślnie wyłączony), klucz modelu i limit szkiców (20 na rekrutację, `PT429`); koszt AI przez rejestr i budżet tylko na ścieżce bramy AI. Bez bramki pakietu | `…/exercise-ai-actions.ts:12, 42, 61`; `…/exercise-generation-action.ts:15, 29-33`; `…/exercise-ai-auto-release-action.ts:13`; `supabase/migrations/20261107171053_exercise_ai_generation.sql:44` | test 6 |
| 7 | Brama pakietu w bazie (dla porównania) | Istnieje tylko dla: sesji AC i pary asesorów (`20261121090000_r3_ac_package_gate.sql`, `20261127160000_r3_ac_pair_package_gate.sql`) oraz wydania testu kompetencji (`20261127170000_r7_competency_test_package_gate.sql:83-91`, `PT402`) | wymienione migracje | test 4 (kontrola pozytywna) |
| 8 | Zamiar katalogu | Niejednoznaczny, patrz „Po ludzku”: tabela pakietów — „Zadania praktyczne” tylko w AC; „Co działa dziś naprawdę” — ćwiczenia i obserwacje to PRESELEKCJA i FREE | `docs/cennik-2026-11-02.md:12-17` oraz `:140-144`; WERYFIKACJA opisana w `:41-44` | — |
| 9 | ROADMAP | R3 mówi tylko o sesji AC („konto bez pakietu AC nie ma dostępu”) i o teście kompetencji w R1; definicji zadań i obserwacji nie przypisuje do pakietu | `docs/ROADMAP.md:110-114` | — |

## Role i izolacja firm — istniejące testy

Uruchamia je CI (`npm run test:assessments`, wymaga PostgreSQL); lokalnie NOT RUN (brak bazy).

| Własność | Test |
|---|---|
| Właściciel i rekruter dopisują wersje z prawdziwym autorem; przeglądający (viewer) tylko czyta | `tests/exercise-database.test.mjs:37, 46`; `tests/exercise-observation-database.test.mjs:64, 72` |
| Anonim, brak tożsamości i obca firma nie zapiszą ani nie odczytają danych | `tests/exercise-database.test.mjs:46`; `tests/exercise-observation-database.test.mjs:72` |
| Historia niezmienna, zadania nie da się przenieść do innej rekrutacji | `tests/exercise-database.test.mjs:56`; `tests/exercise-observation-database.test.mjs:81` |
| Zamknięta lub zarchiwizowana rekrutacja i odebrane członkostwo blokują zapis | `tests/exercise-database.test.mjs:86`; `tests/exercise-observation-database.test.mjs:104` |
| Przestarzała wersja jest odrzucana | `tests/exercise-database.test.mjs:63`; `tests/exercise-observation-database.test.mjs:81` |

**Brak testu odmowy „firma bez pakietu”** — i słusznie, bo takiej odmowy nie ma. Żaden z tych testów nie
daje firmie pakietu ani go nie odbiera: wszystko działa bez wiersza `package:*`.

## Luka? — rozstrzygnięcie

- **Luka techniczna (brama w bazie i aplikacji): brak, jeśli te funkcje są częścią PRESELEKCJI/FREE.**
- **Luka produktowa: możliwa, jeśli „zadania praktyczne” mają być wyłącznie w AC (tabela pakietów).**
  Wtedy rekruter bez pakietu AC ma dziś dostęp do ułożenia i oceniania zadań praktycznych, a
  płatna jest tylko sesja AC i test kompetencji.
- Zmiana dotyka zakresu pakietów, więc to decyzja właściciela (`CLAUDE.md`: „what is in the MVP”,
  „package changes”); ten PR niczego nie zmienia.

## Dodany test (offline, bez PostgreSQL)

`tests/sc016h-exercise-package-gates.test.mjs`, 6 testów, dopisany do grupy `npm run test:assessments`.
Zapisuje obecny stan (nie zmienia zachowania): akcje bez bramki środowiska i pakietu, ale z kontrolą roli i
tenanta; RPC bez `PT402`/`entitlements`, ale z `has_company_access` i `55000`; kontrola pozytywna —
brama kompetencji naprawdę jest bramą pakietu; ekrany definicji i obserwacji bez bramki; AI tylko za
`EXERCISE_AI_ENABLED`. Asercje oznaczone OPEN-DECISION odwraca przyszła poprawka, jeśli właściciel wybierze
bramkę.

Wynik lokalny 18.12.2026: **6/6 PASS** (`node --test tests/sc016h-exercise-package-gates.test.mjs`),
`npm run typecheck` PASS. Cała grupa `test:assessments`: NOT RUN lokalnie (część testów potrzebuje
PostgreSQL; zrobi to CI).

## Propozycja poprawki — TYLKO jeśli właściciel odpowie „te funkcje tylko dla płatnych pakietów” (osobne zadanie L3, SC-016i)

Poziom L3: migracja, funkcje `security definer`, granica zaufania, pakiety.

1. Który pakiet: definicje i obserwacje dla `WERYFIKACJA` i `ASSESSMENT CENTER`, czy tylko dla AC —
   decyzja właściciela razem z odpowiedzią poniżej.
2. Baza (ostateczna brama): w `save_exercise_definition` i `save_exercise_observations` kontrola jak w
   `20261127170000_r7_competency_test_package_gate.sql:83-91`, ale **bez zużywania** puli (`available`
   nie maleje przy zapisie), z `PT402` i polskim komunikatem. Zmiana funkcji wymaga migracji; na produkcji
   tylko przez `db-migrate-production` po zgodzie właściciela. Uwaga: pierwotna migracja ma przypięte
   skróty funkcji (`20261107164219…:6`), więc nowa migracja musi zachować ten schemat.
3. Aplikacja: komunikat o braku pakietu przed formularzem (jak `loadAcPackageState` dla AC), tak aby
   rekruter nie wpisywał treści, której nie zapisze; istniejące zadania i obserwacje firmy, która pakiet
   wykorzysta lub straci, mają pozostać do odczytu.
4. Co z już zapisanymi danymi firm FREE/PRESELEKCJA: zostają, tylko do odczytu (bez usuwania).
5. Testy: odwrócić asercje OPEN-DECISION; dodać testy bazy: firma bez pakietu → `PT402`, z pakietem → zapis,
   obca firma → `42501`; test HTTP ekranu.
6. AI propozycje: ta sama zasada pakietu przed rezerwacją (żeby nie ponosić kosztów AI bez pakietu) — tu
   dochodzi też limit kosztów (agent `limity-ai`).

## Pytanie do właściciela (TAK/NIE)

**Czy ułożenie zadania praktycznego i zapis obserwacji rekrutera ma być dostępne tylko dla firm z
płatnym pakietem (WERYFIKACJA lub ASSESSMENT CENTER)?** Rekomendacja: **NIE na teraz** — zostawić jak
jest (część PRESELEKCJI/FREE, tak mówi cennik w „Co działa dziś naprawdę”), bo sam test kompetencji i
sesja AC, czyli to, co klient kupuje, są już za pakietem. Zamknięcie tego wymagałoby migracji L3 i
zmieniłoby zakres darmowego pakietu.

**Odpowiedź właściciela (18.12.2026, 17:24): „Nie”** (cytat w `docs/DECYZJE.md`). Ćwiczenia i obserwacje
zostają bez bramki pakietu; poprawka SC-016i nie jest wykonywana. Asercje OPEN-DECISION w teście opisują
teraz zachowanie zgodne z decyzją.

## Nie sprawdzano (NOT RUN)

- Testy bazy (`exercise-database`, `exercise-observation-database`) — NOT RUN lokalnie, brak PostgreSQL; CI.
- Zachowanie na wdrożeniu produkcyjnym — NOT RUN (audyt offline, zakaz dostępu do produkcji).
- Konta i pakiety prawdziwych klientów — nie czytano (poza zakresem i poza zasadami dostępu).
