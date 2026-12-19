# R3 — macierz kryteriów odbioru sesji Assessment Center (issue #276), 19.12.2026

Zadanie SC-016p, krok R3 z `docs/ROADMAP.md`, issue #276 (SC-AC-SESSION). To audyt tylko do odczytu:
dla każdego kryterium z treści issue #276 wskazuje, czym jest udowodnione (test, dokument sprawdzenia,
PR), albo oznacza je jako LUKA. Drugą częścią jest ocena obserwacji O2 z
`docs/checks/r3-preview-second-attempt-2026-12-19.md`.

Kodu aplikacji, bazy, migracji ani uprawnień w tym PR nie zmieniano. Nowych przejść na Preview nie
robiono. Produkcji nie dotykano.

**Wynik w skrócie:** każde kryterium z issue #276 ma dowód w testach i co najmniej jednym przejściu
na Preview albo w teście HTTP. Twardych luk wobec treści issue nie znaleziono. Są trzy uwagi (U1–U3),
które nie blokują odbioru. Obserwacja O2 jest **zamierzona** i zgodna z opisanym kontraktem ról — to
nie jest luka w uprawnieniach.

## Testy uruchomione w tej sesji (lokalnie, 19.12.2026, gałąź z `integration` 51708cc)

| Polecenie | Wynik |
|---|---|
| `npm ci` | PASS |
| `npm run typecheck` | PASS |
| `npm run build` | PASS przy drugim uruchomieniu; pierwsze przerwane przez znany `SecurityFatalError` audytu Next.js (osobny temat, PR #646), bez zmian w kodzie między uruchomieniami |
| `node --experimental-strip-types --test tests/ac-session.test.mjs tests/ac-session-export.test.mjs tests/sc016o-pair-package-message.test.mjs tests/ac-package.test.mjs` | PASS 28/28 |
| `npm run test:ac-session-http` (prawdziwy serwer Next, syntetyczna granica logowania i bazy) | PASS 17/17 (2 testy główne z podtestami) |
| `npm run test:ac-session-db` (lokalny, jednorazowy PostgreSQL 16, pełny łańcuch migracji, dane syntetyczne) | PASS 74/74 (z podtestami) |
| Ten sam zestaw bazy na PostgreSQL 17 | NOT RUN lokalnie (robi to CI) |
| Przejście w przeglądarce na Preview | NOT RUN w tej sesji (zgodnie z zadaniem; użyto wyników SC-016d i SC-016l) |

## Macierz kryteriów

Skróty plików testów: `ac-session` = `tests/ac-session.test.mjs`, `ac-db` = `tests/ac-session-database.test.mjs`,
`ac-conc` = `tests/ac-session-concurrency.test.mjs`, `ac-http` = `tests/ac-session-http.test.mjs`,
`ac-2nd-http` = `tests/ac-session-second-attempt-http.test.mjs`, `016a` = `tests/sc016a-ac-end-to-end-database.test.mjs`,
`ac-export` = `tests/ac-session-export.test.mjs`. Przejścia na Preview: SC-016d =
`docs/checks/r3-preview-walk-2026-12-18.md` (PR #659), SC-016l = `docs/checks/r3-preview-second-attempt-2026-12-19.md` (PR #685).
Kontrakt: `docs/sc-ac-session-276.md`.

### Zakres sesji

| # | Kryterium z #276 | Dowód | Stan |
|---|---|---|---|
| K1 | Plan pokrycia kompetencji | Trigger na `ac_sessions` nie pozwala otworzyć sesji, gdy kompetencja nie ma etapu. `ac-db` › „a competency without a covering stage blocks opening; the complete plan opens and then freezes”; `ac-session` › „coverage plan: an uncovered competency is named…”, „synthetic HRBP template: … complete coverage”. PR #434, #471. Preview: SC-016d krok 3, 5 | POKRYTE |
| K2 | 5–6 finalistów zalecane, najwyżej 10 | Limit w tabeli (`slot 1–10`), zalecenie tylko jako komunikat (`finalistAdvice`, widoczny na stronie sesji). `ac-session` › „finalists: five to six is advice, ten is the limit”; `ac-db` › „AC session: hard cap of ten finalists in the table, five to six only recommended”, „AC session concurrency: parallel adds never exceed ten finalists or reuse a slot”; `ac-conc` › „the tenth slot, the shortlist rule and the plan freeze serialize”. PR #434, #512 | POKRYTE (na Preview tylko 1–2 finalistów — uwaga U3) |
| K3 | Finalista tylko z krótkiej listy (reguła R1) | `ac-db` › „finalists come only from the active shortlist of this recruitment (rule R1), also below the RPC”, „rule R1 again: no reconciliation or answer for a finalist taken off the shortlist”. PR #434 | POKRYTE |
| K4 | Wieloetapowe case study | Etapy 1–8, każdy z własną, niezmienną wersją ćwiczenia. Szablon HRBP: 3 etapy case study + symulacja. `ac-session` › „synthetic HRBP template…”; `ac-db` › „only the owner plans; invalid plans, foreign or non-AC revisions and a second session are refused”. PR #434, #471. Preview: SC-016d (4 etapy × 2 finalistów, 8 par) | POKRYTE |
| K5 | Symulacja z człowiekiem | Rodzaj etapu `human_simulation` wymaga opisu roli człowieka (`counterpart`); bez niego odmowa. `ac-db` › test planowania (odmowy dla `human_simulation` bez opisu lub z za krótkim). Szablon HRBP ma etap symulacji. Preview: SC-016d — arkusze obu asesorów także na etapie symulacji | POKRYTE |
| K6 | Case HRBP lub sprzedażowy: diagnoza przyczyn, konsekwencje finansowe, zmiana | `lib/assessment-center-session-template.ts`: etap 1 diagnoza przyczyn rotacji, etap 2 konsekwencje finansowe, etap 3 plan zmiany, etap 4 rozmowa z człowiekiem; dane fikcyjne. `ac-session` › „synthetic HRBP template…”. PR #434, #471. Preview: SC-016d, SC-016l (sesja z szablonu HRBP) | POKRYTE (wariant HRBP; szablonu sprzedażowego nie ma — uwaga U1) |

### Niezależna ocena dwóch asesorów

| # | Kryterium z #276 | Dowód | Stan |
|---|---|---|---|
| K7 | Dwóch asesorów na etap | Para z silnika R13, jedna na finalistę i etap, tylko właściciel przypisuje, dwie różne osoby z firmy. `ac-db` › „one pair per finalist and stage through the R13 engine…”, „a person from another company or with no membership is refused as either assessor”, „AC session assessors: only current recruiters of the owning company…”; `016a` › „assessor rule: owner and a current recruiter only…”, „both assessors work every stage of both finalists independently, reconcile and confirm”. PR #434, #633. Preview: SC-016d kroki 6–8 | POKRYTE |
| K8 | Niezależne obserwacje, brak wzajemnego podglądu przed oddaniem | `ac-db` › „an assessor never sees the other sheet before both are submitted; no reconciliation or feedback before that”, „free text is withheld from an assessor who still owes an independent sheet for that finalist” (`textHidden`); `ac-export` › „ślepa ocena: bez własnego arkusza plik nie zawiera tekstów innych asesorów ani eksperta” (+ obrona w głąb). PR #434, #480. Preview: SC-016d krok 7 („drugiego arkusza nie widać”) | POKRYTE |
| K9 | Równoczesna praca asesorów | `ac-db` › „AC session concurrency: two assessors saving the same sheet at the same moment never lose or overwrite a sheet”, „… a second attempt cannot start while the first is open, and one entry is kept per step”; `ac-conc` › „reconciliation is recorded once and answered once under concurrency”. PR #512 | POKRYTE |
| K10 | Uzgodnienie albo jawna rozbieżność | Uzgodniona ocena musi być jedną z dwóch oddanych (bez „uśredniania”); rozbieżność zostaje z obiema ocenami; drugi asesor potwierdza albo kwestionuje; zapis niezmienny. `ac-db` › „reconciliation: agreed rating is one of the two given, a difference may stay explicit, the record is named and immutable”; `ac-session` › „a disputed reconciliation is never shown as an agreement”, „reconciliation form: one decision per criterion, justified…”. PR #434. Preview: SC-016d kroki 9, 10, 12 | POKRYTE |
| K11 | Późniejsze porównanie z dowodami | Raport: obaj asesorzy przy każdej kompetencji, pozycje uzgodnione i rozbieżne, jawne braki dowodów („brak danych”). `ac-db` › „report: both assessors per competency, agreed versus discrepant, first versus revised, "brak danych", no ranking or decision”; `ac-session` › „#338: explicit evidence gaps per finalist…”; `ac-export` › „#338: sekcja „Brak dowodu”…”. PR #508, #480. Preview: SC-016d kroki 11–14 | POKRYTE |

### Druga próba

| # | Kryterium z #276 | Dowód | Stan |
|---|---|---|---|
| K12 | Pierwsza próba zachowana (nie do nadpisania) | Dziennik tylko do dopisywania; druga „pierwsza próba” → odmowa; zmiana lub usunięcie wiersza → odmowa. `ac-db` › „second attempt: first work, feedback, revised work and a separate proof of change are append-only and ordered”; `ac-2nd-http` › „first version: written once, shown, and the next steps do not exist before their predecessors”. PR #434, #683. Preview: SC-016l kroki 3, 6, 16 (ten sam czas i suma kontrolna przed i po) | POKRYTE |
| K13 | Informacja zwrotna | Tylko asesor pary, dopiero po oddaniu obu arkuszy i po pierwszej próbie. `ac-db` › ten sam test (odmowa `42501` dla osoby spoza pary); `ac-2nd-http` › „feedback, revised work and proof of change, in order, by the assessor…”, „roles: a recruiter outside the pair gets no feedback or proof form and a replayed action is refused…”. PR #683. Preview: SC-016l kroki 4, 5, 7 | POKRYTE |
| K14 | Poprawiona praca | Dopiero po informacji zwrotnej; pierwsza próba bez zmian obok. `ac-db`, `ac-2nd-http` (jw.), `016a` › „second attempt of finalist 1: first work, feedback, revised work and proof of change”. Preview: SC-016l krok 6 | POKRYTE |
| K15 | Odrębny dowód zmiany | Osobny zapis asesora pary: co się zmieniło, dowód, ocena dowodu (`change_confirmed` / `change_partial` / `no_change_observed` / `insufficient_data`); „Niewystarczające dane” tylko bez tekstu dowodu. `ac-db` (jw., w tym odmowy dla oceny „hire” i pustego dowodu); `ac-2nd-http` › „proof "insufficient data" is stored without evidence text and shown as "brak danych"”. PR #683. Preview: SC-016l kroki 7, 9 | POKRYTE |

### Raport i ekspert

| # | Kryterium z #276 | Dowód | Stan |
|---|---|---|---|
| K16 | Raport sesji | Jeden model odczytu dla strony, raportu i CSV; bez rankingu, punktów i decyzji o zatrudnieniu; kolejność finalistów = kolejność dodania. `ac-session` › „report: both assessors per competency…, no ranking”; `ac-http` › „panel to result…”, „missing data stays "brak danych"; no points, ranking position or hiring suggestion anywhere”; CSV z rejestrem pobrań: `ac-export`, `tests/ac-session-export-audit-database.test.mjs`. PR #434, #480, #486, #500, #513. Preview: SC-016d kroki 11–14, SC-016l krok 12 | POKRYTE |
| K17 | Konsultacja eksperta | Notatki eksperta dopisywane (nie da się ich zmienić), pokazane w raporcie z autorem; wstrzymane dla osoby z nieoddanym arkuszem. `ac-2nd-http` › „expert note: any editor appends, it shows in the report, earlier notes stay”; `ac-session` › „all append-only expert notes remain readable after the 200th note”. PR #683. Preview: SC-016l kroki 10–12 | POKRYTE (bez osobnej roli „ekspert” — uwaga U2) |
| K18 | Zamknięta sesja zamrożona | `ac-db` › „a closed session is frozen: no sheet, pair, reconciliation, answer or entry changes its report”; `ac-2nd-http` › „a closed session shows the written evidence but offers no form…”, „O1: a closed session hides the reconciliation and answer forms…”; `016a` › „closing needs no package; the closed report is frozen and the package is not consumed”. PR #686. Preview: SC-016d krok 15, SC-016l kroki 13–15 | POKRYTE |

### Testy wymagane w #276

| # | Rodzaj testu | Dowód | Stan |
|---|---|---|---|
| T1 | Przypadek pozytywny | `ac-db` › „AC session R16: plan → finalists → two assessors → reconciliation → second attempt → report → erasure”; `016a` (cała ścieżka z pakietem AC). PR #434, #633. Preview: SC-016d, SC-016l — wszystko PASS | POKRYTE |
| T2 | Brak danych | `ac-http` › „missing data stays "brak danych"…”; `ac-session` › „malformed payloads fail closed instead of rendering a partial report”; `ac-db` › odmowy `22023` dla pustych i za krótkich zapisów; `ac-2nd-http` › „brak danych” w dowodzie zmiany. PR #508, #683 | POKRYTE |
| T3 | Nieuprawniona rola | `ac-db` › „foreign company, viewer and unknown ids cannot find, read or write anything in the session”, „a removed member cannot …”, „a recruiter demoted to viewer cannot be assigned or write…”; `ac-2nd-http` › test „roles: …” (rekruter spoza pary, widz). Preview: SC-016l kroki 5, 7, 8 | POKRYTE |
| T4 | Dostęp między firmami | `ac-db` › „foreign company, viewer and unknown ids…”; `016a` › „no package: the owner of company A and company B get no session, and learn nothing about each other”, „paid package: only company A can plan; company B still has no access…”; `ac-http` › „a foreign company, a foreign recruitment in the URL and a malformed payload never leak or half-render”; `ac-export` › „dostęp: … obca firma/rekrutacja … 404”. Preview: SC-016d krok 17 | POKRYTE |
| T5 | Test integracyjny od panelu do wyniku | `ac-http` › „panel to result: plan, both assessors, agreed and discrepant items, first and revised attempt, expert note” (prawdziwa strona Next, syntetyczna granica logowania i bazy); `ac-2nd-http` (zapis przez prawdziwe formularze strony). Z prawdziwą bazą: ręczne przejścia SC-016d i SC-016l na Preview | POKRYTE |
| T6 | Typecheck / build | Ta sesja: PASS (build przy drugim uruchomieniu, patrz wyżej); CI na każdym PR | POKRYTE |
| T7 | Niezależny review | Każdy PR kroku (#434, #471, #480, #486, #500, #508, #512, #513, #633, #637, #641, #659, #683, #685, #686, #687, #688) scalony do `integration` po werdykcie niezależnej sesji | POKRYTE |
| T8 | Dane syntetyczne, minimalizacja, retencja | Tylko tekst wpisany przez zespół, z limitami długości, bez plików; zapis przesuwa zegar retencji; kontrolowane usunięcie finalisty usuwa dokładnie jego dane. `ac-db` › „writes advance the retention clock; a frozen finalist disappears…”, „controlled erasure removes exactly the confirmed finalist…”. Wszystkie przejścia na Preview na danych fikcyjnych (`example.com`, „(test)”) | POKRYTE |

### Dostęp tylko z pakietem (kryterium R3 z `docs/ROADMAP.md`, nie z #276)

Dla pełności: sesję tworzy i otwiera tylko firma z opłaconym pakietem ASSESSMENT CENTER —
`tests/ac-package-gate-database.test.mjs`, `tests/ac-pair-package-gate-database.test.mjs`, `016a`,
`ac-http` › „R3: without the paid ASSESSMENT CENTER package…”, `tests/sc016o-pair-package-message.test.mjs`.
PR #503, #554, #637, #641, #688. Preview: SC-016d kroki 1–2. Zostaje uruchomienie płatności na żywo (R7).

## Luki i uwagi

**Twardych luk wobec treści issue #276 nie znaleziono.** Uwagi, które nie blokują odbioru:

- **U1. Szablon tylko HRBP.** #276 mówi „case HRBP lub sprzedażowy”, więc HRBP wystarcza. Gotowego
  szablonu sprzedażowego nie ma; firma może zbudować własne etapy z własnych ćwiczeń AC.
- **U2. Brak osobnej roli „ekspert”.** Notatkę eksperta zapisuje każdy członek zespołu z prawem
  edycji (właściciel albo rekruter), z autorem i czasem. Zewnętrzny ekspert bez konta w firmie nie może
  jej wpisać sam — wpisuje ją ktoś z zespołu. Tak jest opisane w kontrakcie (`docs/sc-ac-session-276.md`,
  tabela RPC). Osobna rola eksperta byłaby nowym zakresem i decyzją właściciela, nie poprawką.
- **U3. Liczba finalistów na Preview.** Przejścia na Preview miały 1–2 finalistów. Limit 10 i zalecenie
  5–6 są sprawdzone testami bazy (także wyścig o dziesiąte miejsce), nie ręcznie na ekranie.

## Obserwacja O2 — czy to zamierzone?

**O2 (z SC-016l):** formularze „Zapisz pierwszą próbę” i „Zapisz poprawioną pracę” widzi każdy członek
zespołu z prawem edycji, także asesor spoza pary i także na etapie bez przypisanej pary.

**Werdykt: zamierzone, zgodne z kontraktem ról. To nie jest luka w uprawnieniach.**

Co sprawdzono:

1. **Kontrakt (`docs/sc-ac-session-276.md`).** Tabela RPC: `ac_session_record_entry` — „właściciel/rekruter;
   informacja zwrotna i dowód zmiany tylko asesor pary”. W decyzjach projektowych: „praca kandydata
   (pierwsza próba i poprawiona praca) nie jest ukrywana … Te zapisy wpisuje zespół”. Pierwsza próba
   i poprawiona praca to **praca finalisty** przepisana do systemu przez zespół, a nie ocena. Oceną są
   arkusze, uzgodnienie, informacja zwrotna i dowód zmiany — i te są zastrzeżone dla pary.
2. **Baza (`supabase/migrations/20261112120000_sc_ac_session_inventory_r16.sql`, funkcja
   `public.ac_session_record_entry`).** Każdy zapis wymaga członka firmy z prawem edycji
   (`has_company_access(…, true)`), otwartej sesji, finalisty tej sesji i aktywnego wpisu na krótkiej
   liście. Dla `feedback` i `change_proof` funkcja dodatkowo wymaga, by zapisujący był jednym z dwóch
   asesorów pary i by oba arkusze były oddane (komentarz w kodzie: „Feedback and the proof of change are
   assessor records…”). Dla `first_attempt` i `revised_attempt` tego warunku celowo nie ma. Poprawionej
   pracy nie da się zapisać przed informacją zwrotną asesora pary. Tabela jest w schemacie `private`,
   bez polityk RLS dla ról API — dostęp tylko przez tę funkcję.
3. **Ekran (`app/dashboard/[companyId]/recruitments/[recruitmentId]/assessment-center/page.tsx`).**
   Formularz pierwszej próby: `processOpen && !attempt.firstAttempt`; poprawionej pracy:
   `processOpen && !finalist.textHidden && attempt.feedback && !attempt.revisedAttempt`; informacji
   zwrotnej i dowodu zmiany — dodatkowo `isAssessor`. Ekran pokazuje dokładnie to, na co pozwala baza.
   Widz (`viewer`) nie widzi strony wcale (404).
4. **Testy.** `ac-db` (rekruter spoza pary dostaje odmowę przy informacji zwrotnej, ale pierwszą próbę
   zapisuje zespół), `ac-2nd-http` › „roles: …” i SC-016l kroki 5, 7 i 8 potwierdzają ten sam podział.

**Etap bez pary.** Pierwszą próbę da się zapisać, zanim właściciel przypisze parę. To nie jest ślepa
uliczka: przy otwartej sesji właściciel może przypisać parę później, a informacja zwrotna (i dalej
poprawiona praca oraz dowód zmiany) czeka, aż para odda oba arkusze. Zapisana praca nie zdradza żadnej
oceny, bo ocen jeszcze nie ma.

**Proponowany osobny krok (opcjonalny, tylko ekran, bez zmiany uprawnień):** na etapie bez pary pod
pierwszą próbą pokazać krótką podpowiedź, np. „Informację zwrotną zapisze asesor pary — najpierw
przypisz parę asesorów do tego etapu.” Gdyby właściciel chciał, by pracę finalisty wpisywał wyłącznie
asesor pary, to byłaby zmiana kontraktu ról (baza i ekran) — nowy zakres, decyzja właściciela, nie
poprawka błędu.

## Czego ten dokument nie dowodzi

- Nie powtarza przejść na Preview; opiera się na SC-016d (18.12.2026) i SC-016l (19.12.2026).
- Testy bazy na PostgreSQL 17 — NOT RUN lokalnie (CI).
- Płatność pakietu AC na żywo — poza #276, w R7.
