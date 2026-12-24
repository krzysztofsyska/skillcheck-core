# SkillCheck — roadmapa (kolejność prac)

## Zasady tego pliku

1. **To jedyne źródło kolejności prac w tym repozytorium.** `AGENTS.md`, `CLAUDE.md`,
   `docs/BACKLOG.md` (archiwum) i kolejka w [#367](https://github.com/krzysztofsyska/skillcheck-core/issues/367)
   tylko na nie wskazują. Gdy coś się nie zgadza, obowiązuje ten plik.
2. **Kolejność, zakres, etapy i pozycje zmienia wyłącznie właściciel.** Agent nie dopisuje, nie
   usuwa i nie przestawia pozycji z własnej inicjatywy.
3. **Statusy aktualizuje wykonawca** w tym samym PR, który kończy albo zaczyna krok: status
   (DO ZROBIENIA / W TOKU / ZROBIONE / DO SPRAWDZENIA) i dowód (numer PR, plik). Wpisany status
   opisuje stan `integration` po scaleniu tego PR. Recenzent sprawdza, że status zgadza się
   z diffem. Status oznacza stan na `integration`, nie na produkcji.
4. **Decyzje właściciela** zapisujemy wyłącznie w [docs/DECYZJE.md](DECYZJE.md), jako dosłowne
   cytaty z datą. Tutaj zostaje tylko ich skutek.

Bramki bezpieczeństwa (migracje produkcyjne, sekrety, ustawienia, kasowanie danych, nowe koszty,
nowe realne wysyłki, polityka wydań #369, ścieżka płatności) są w `AGENTS.md`. Ten plik ich nie
definiuje; skutek decyzji z 19.11.2026 i 20.11.2026 (płatności na Stripe, voicebot do 50 zł/mies.)
jest tylko odnotowany w etapach poniżej, a reguły i cytaty są w `AGENTS.md` i `docs/DECYZJE.md`.

Statusy ustalono 17.11.2026 z kodu na `integration` (`7ebd063`) oraz z issue i PR.

## Etapy — cały SkillCheck

| Etap | Cel biznesowy | Gotowe, gdy | Gdzie |
|---|---|---|---|
| **1. Pierwsza sprzedaż** | firma kupuje FREE / PRESELEKCJĘ przez Stripe i dostaje raport | pierwsza prawdziwa płatność za PRESELEKCJĘ | repo `skillcheck-preselekcja`, jego [docs/ROADMAP.md](https://github.com/krzysztofsyska/skillcheck-preselekcja/blob/integration/docs/ROADMAP.md) |
| **2. WERYFIKACJA gotowa** | rekruter daje test kompetencji z shortlisty i dostaje rozszerzony raport | ścieżka R1 + R2 przechodzi na Preview, pakiet opisany na stronie (R4) | to repo: R1, R2, R4 |
| **3. Assessment Center gotowe** | firma prowadzi sesję finalistów z dwoma asesorami | ścieżka R3 przechodzi na Preview dla konta firmy z pakietem | to repo: R3 |
| **4. Później** | kalkulator wyceny i voicebot | — | to repo: R5, R6 |

Etap 1 nie blokuje etapów 2–3: oba repozytoria pracują równolegle. Kolejność w tym repozytorium
wyznacza lista „Kolejność funkcji” niżej.

## Kolejność funkcji

Wykonawca bierze pierwszy wolny krok z najwyższej pozycji, pomijając pozycje oznaczone CZEKA.

Ceny pakietów: [docs/cennik-2026-11-02.md](cennik-2026-11-02.md) (jedyne źródło liczb).

Kolejność ustalona w przeglądzie SC-000–SC-021 (26.11.2026, `docs/DECYZJE.md`): najpierw R0, potem
R1 (SC-014), R2 (SC-015), R3 (SC-016) i R7 (SC-019). R6 bez zmian. R8 i R9 idą równolegle,
z niższym priorytetem: może je brać osobna sesja wykonawcy, ale nie mogą blokować R0–R3 ani R7.
Przypisanie wszystkich numerów SC — w sekcji „Rejestr numerów SC” niżej.

### R0. Fundament i preselekcja CV w core — pełny test (SC-002–SC-010, od 26.11.2026)

Testy na Preview (`skillcheck-preview`) i danych fikcyjnych. Na produkcji tylko odczyt i testy
dymne publikatora; zmiany bazy produkcyjnej wyłącznie przez `db-migrate-production` po zgodzie
właściciela. Kroki SC-005–SC-009 to jedna droga klienta: wgranie CV → analiza AI → zatwierdzenie →
ranking i shortlista → raport i pobranie.

| Krok | Gotowe, gdy | Status | Dowód |
|---|---|---|---|
| SC-002 — zgodność bazy: Preview, produkcja i kod (produkcja ma wszystkie migracje z `main` od 25.11.2026, zob. R7) | jest raport różnic (`docs/checks/`); każda różnica jest poprawiona albo opisana jako osobny krok; ponowne porównanie nie pokazuje rozbieżności | W TOKU (raport różnic: `docs/checks/sc002-db-parity-2026-11-26.md`; Preview wyrównana z kodem 27.11.2026: dograne 4 brakujące migracje, w tym zatwierdzanie wyników analizy CV, ponowne porównanie — każda migracja z kodu jest na Preview z identyczną treścią (`docs/checks/sc002b-preview-sync-2026-11-27.md`); zostają opisane pozostałości tylko na Preview (schemat `checkout` i 3 wpisy w rejestrze, do decyzji: usunąć czy zostawić); porównanie z produkcją na żywo NOT RUN — brak potwierdzonego połączenia tylko do odczytu) | PR #615, PR #625 |
| SC-004 — izolacja firm: dwie fikcyjne firmy, różne role, praca równoczesna | automatyczny test w stałym zestawie testów pokazuje, że żadna firma nie widzi ani nie zmienia ocen, historii i danych drugiej | ZROBIONE | PR #614: `tests/tenant-isolation-database.test.mjs` w `npm run test:db` (CI); lokalnie na PostgreSQL 16: nowy plik 10/10 podtestów (w tym dowód negatywny sprawdzający, że kontrola wykrywa wyciek) i cały `npm run test:db` 49/49 zielone |
| SC-005 + SC-006 — droga CV → wynik na ekranie dla ról: zarządzający, rekruter, tylko odczyt | test końcowy przechodzi na Preview; każda ocena ma uzasadnienie cytatem z CV; każda rola widzi i robi tylko to, co powinna | W TOKU (część bez klucza AI przetestowana w bazie z atrapą AI; SC-005b: wyjaśnienie AI bez żadnego prawdziwego cytatu nie jest zapisywane ani pokazywane; SC-005c: w takim wierszu nie ma też „brakujących informacji” od AI, a zamiast pytania AI jest neutralne pytanie o wymaganie; oba na produkcji dopiero po wdrożeniu pracownika analizy, #461; SC-005d: ekran przygotowania do rozmowy bierze neutralne pytanie z jednego wspólnego miejsca; zostaje przejście na Preview z prawdziwym kluczem dostawcy AI — zob. „Czeka na właściciela”; SC-005e: czas ostatniej zmiany w macierzy dowodów pokazany w czasie polskim — ZROBIONE; SC-005f: czas dodania CV i paczki CV pokazany w czasie polskim — ZROBIONE; SC-005g: przygotowanie do rozmowy w zakończonym procesie mówi, dlaczego nie da się zrobić nowej analizy — ZROBIONE; SC-005h: ekran analizy zakończonego procesu nie mówi, że materiał wymaga uzupełnienia — ZROBIONE; SC-005i: wgrywanie wielu CV mówi od razu, że stanowisko jest zarchiwizowane — ZROBIONE; SC-005j: kandydata nie da się przypisać do rekrutacji wstrzymanej lub zamkniętej, a karta kandydata mówi dlaczego — ZROBIONE; SC-005k: strona rekrutacji pokazuje jej status, a w rekrutacji wstrzymanej lub zamkniętej mówi, że nie można dodawać CV — ZROBIONE; SC-005l: rekrutacja na zarchiwizowane stanowisko nie jest proponowana przy przypisywaniu kandydata ani do wgrywania CV, a ekran mówi dlaczego — ZROBIONE; SC-005m: karta kandydata mówi przy rekrutacji, że jest wstrzymana lub zamknięta — ZROBIONE; SC-005n: „Nowa rekrutacja” i nazwy stanowisk na liście rekrutacji działają także przy ponad 50 stanowiskach — ZROBIONE; SC-005p: strona rekrutacji pokazuje wszystkich kandydatów także przy kilkuset osobach — ZROBIONE; SC-005o: starsze stanowiska i rekrutacje da się otworzyć z panelu firmy — ZROBIONE; SC-005q: karta kandydata pokazuje nazwy wszystkich jego rekrutacji i proponuje każdą otwartą także przy bardzo wielu rekrutacjach w firmie — ZROBIONE; SC-005r: ekran wgrywania wielu CV mówi, że nie udało się odczytać pakietu albo wcześniejszych paczek, zamiast pokazać pusty pakiet i brak paczek — ZROBIONE; SC-005s: strona rekrutacji mówi, że nie udało się wczytać wyników preselekcji, zamiast twierdzić, że ich nie ma — ZROBIONE; SC-005t: strona paczki CV mówi, że nie udało się wczytać postępu, i pozwala spróbować ponownie, zamiast „nie znaleziono strony” — ZROBIONE; SC-005u: przegląd analizy i shortlista mówią, że nic nie zapisano z powodu chwilowego błędu, zamiast „analiza została zastąpiona” — ZROBIONE; SC-005v: dodanie i zatwierdzenie CV oraz przypisanie kandydata mówią o chwilowym błędzie, zamiast „nie znaleziono” — ZROBIONE; SC-005w: rozpoczęcie i zamknięcie wgrywania wielu CV odróżniają chwilowy błąd odczytu od braku rekrutacji lub dostępu — ZROBIONE; SC-005x: wysyłanie pliku CV ponawia się po chwilowym błędzie odczytu paczki, a przeniesienie do innej grupy mówi o błędzie zamiast „nie znaleziono kandydata” — ZROBIONE; SC-005y: przegląd, shortlista i ponowienie analizy mówią o chwilowym błędzie zamiast „nie znaleziono zgłoszenia” lub „wynik jest nieaktualny” — ZROBIONE; SC-005z: zapis CV, kandydata, stanowiska, profilu firmy i rekrutacji przy chwilowym błędzie sprawdzania dostępu zostawia formularz z wpisaną treścią, a po odmowie listy wyboru zostają na wybranej pozycji — ZROBIONE; SC-005aa: po odmowie zapisu werdykt w macierzy dowodów i wybory w przeglądzie rekrutera zostają na wybranej pozycji — ZROBIONE; SC-005ab: gdy na ekranie analizy nie da się na chwilę sprawdzić dostępu, rekruter czyta, że nic nie zapisano, a wpisana treść zostaje w formularzu — ZROBIONE; SC-005ac: po odmowie zapisu oznaczenie wymagania zostaje takie, jak wybrał rekruter, a po zapisie lista pokazuje zapisane — ZROBIONE; SC-005ad: gdy przy przenoszeniu kandydata do innej grupy nie da się na chwilę sprawdzić dostępu, rekruter czyta, że nic nie przeniesiono, a wybrana grupa i uzasadnienie zostają w formularzu — ZROBIONE) | issue #869, PR #877 (SC-005ad): `tests/sc005ad-move-group-access-read-errors.test.mjs`; issue #863, PR #874 (SC-005ac): `tests/sc005ac-requirement-mark-reset.test.mjs`; issue #862, PR #873 (SC-005ab): `tests/sc005ab-screening-access-read-errors.test.mjs`; issue #858, PR #867 (SC-005aa): `tests/sc005aa-screening-select-reset.test.mjs`; issue #848, PR #857 (SC-005z): `tests/sc005z-access-read-errors.test.mjs`; issue #842, PR #854 (SC-005y): `tests/sc005y-screening-context-read-errors.test.mjs`; issue #841, PR #852 (SC-005x): `tests/sc005x-bulk-item-read-errors.test.mjs`; issue #837, PR #847 (SC-005w): `tests/sc005w-bulk-write-read-errors.test.mjs`; issue #835, PR #846 (SC-005v): `tests/sc005v-cv-assign-read-errors.test.mjs`; issue #834, PR #845 (SC-005u): `tests/sc005u-screening-write-read-errors.test.mjs`; issue #808, PR #814 (SC-005t): `tests/sc005t-batch-read-errors.test.mjs`; issue #807, PR #813 (SC-005s): `tests/sc005s-preselection-groups-error.test.mjs`; issue #803, PR #809 (SC-005r): `tests/sc005r-bulk-read-errors.test.mjs`; issue #798, PR #805 (SC-005q): `tests/sc005q-candidate-card-recruitments.test.mjs`; issue #790, PR #802 (SC-005o): `tests/sc005o-company-panel-pages.test.mjs`; issue #794, PR #801 (SC-005p): `tests/sc005p-recruitment-candidates.test.mjs`; issue #789, PR #796 (SC-005n): `tests/sc005n-new-recruitment-positions.test.mjs`; issue #788, PR #793 (SC-005m): `tests/sc005m-candidate-recruitment-status.test.mjs`; issue #780, PR #785 (SC-005l): `tests/sc005l-archived-position.test.mjs`; issue #776, PR #783 (SC-005k): `tests/sc005k-recruitment-status.test.mjs`; issue #773, PR #778 (SC-005j): `tests/sc005j-assign-open-recruitment.test.mjs`; issue #759, PR #767 (SC-005i): `tests/sc005i-bulk-archived-position.test.mjs`; issue #757, PR #764 (SC-005h): `tests/sc005h-closed-process-screening.test.mjs`; issue #750, PR #753 (SC-005g): `tests/sc005g-closed-process-interview.test.mjs`; issue #736, PR #743 (SC-005f): `tests/sc005f-cv-added-time.test.mjs`; issue #727, PR #734 (SC-005e): `tests/screening-ui.test.mjs`; issue #715, PR #716 (SC-005d): `tests/individual-questions.test.mjs`; PR #708 (SC-005c, issue #705): `tests/screening-evidence-schema.test.mjs`, `tests/individual-questions.test.mjs` i test z PR #700; PR #704 (SC-005b, issue #702): `tests/screening-evidence-schema.test.mjs` i test z PR #700; PR #700: `tests/sc005-cv-result-roles-database.test.mjs` (`npm run test:candidate-report-db`), macierz ról i ustalenia w `docs/checks/sc005a-cv-result-roles-2026-12-21.md` |
| SC-007 — brak podwójnego liczenia i oznaczanie starych wyników (po zmianach wgrywania wielu CV) | test: równoczesne próby i ponowienia zużywają limit raz; zmiana CV lub wymagań oznacza wynik jako nieaktualny | ZROBIONE | PR #616: test „SC-007” w `tests/cv-bulk-database.test.mjs` na pełnym łańcuchu migracji (test gotowy i zielony na PostgreSQL 16) |
| SC-003 — zgodność zapisu ocen z projektem (#4) | krótka lista zgodności i różnic w `docs/checks/`; różnice poprawione albo opisane jako osobne kroki | ZROBIONE (lista zgodności); SC-003a ZROBIONE (scalone PR #624; migracja 20261127120000 na produkcję po zgodzie właściciela) | PR #622: `docs/checks/sc003-assessment-storage-2026-11-27.md` — 18 z 21 punktów zgodnych; ocena `verdict` zamiast `rating` opisana w projekcie, opis w `docs/database.md` poprawiony; brak historii poprawek człowieka per kryterium → osobny krok #621 (L3), zrobiony jako SC-003a: historia poprawek per kryterium — PR #624 (migracja 20261127120000, test w bazie zielony na PostgreSQL 16, 9 z 9 wyników node:test) |
| SC-008 — ranking i shortlista, także przy ocenie niepełnej lub nieaktualnej | test od ocenionych CV do zatwierdzonej shortlisty przechodzi; ocena niepełna lub nieaktualna jest wyraźnie oznaczona | ZROBIONE (test zielony lokalnie na PostgreSQL 16 z pełnym łańcuchem migracji, 25 z 25 testów; nie znaleziono błędu w kodzie aplikacji); SC-008a: dodawanie i usuwanie z shortlisty na ekranie analizy — ZROBIONE (bez migracji); SC-008b: przejście na Preview 21.12.2026 — CZĘŚCIOWE (dodanie, wydanie testu, finalistka AC, usunięcie i ponowne dodanie PASS; ekran AC nie mówi, że finalistka wypadła z shortlisty; część ekranów po usunięciu NOT RUN, zatrzymała ją kontrola przeglądarki Vercel) | PR #617: test „SC-008 from assessed CVs…” w `tests/screening-ranking-database.test.mjs`; SC-008a: PR #701, test `tests/sc008a-shortlist-ui-database.test.mjs`; SC-008b: issue #703, `docs/checks/r3-r1-preview-shortlist-walk-2026-12-21.md` |
| SC-009 — raport z preselekcji i pobranie pliku | test całej drogi przechodzi na Preview; przykładowy raport (zrzuty i plik w `docs/checks/`) wskazany w raporcie statusu do akceptacji właściciela | W TOKU (część bez klucza AI: test w bazie gotowy; wpis w rejestrze przy pobraniu CSV preselekcji scalony (PR #630, na `main` od promocji PR #631), migracja na produkcji czeka na zgodę właściciela; zostaje przejście na Preview, które wymaga klucza dostawcy AI, i przykładowy raport do akceptacji właściciela) | PR #623: test „SC-009” w `tests/sc009-preselection-report-database.test.mjs` (`npm run test:candidate-report-db`) na pełnym łańcuchu migracji: właściwi kandydaci, oceny z uzasadnieniem i cytatem, oznaczenie oceny niepełnej, nieaktualnej i niezatwierdzonej, wpis w rejestrze przy pobraniu raportu kandydata, odmowa dla obcej firmy, osoby spoza firmy i niezalogowanej; znaleziona luka: plik CSV raportu preselekcji nie zapisuje wpisu w rejestrze pobrań (osobny krok L3: issue #628, PR #630 — migracja `20261127140000_sc009a_screening_report_export_audit.sql`, plik wydawany dopiero po zapisie wpisu; test `todo` zamieniony na prawdziwy, plus test, że obca firma nie zapisze ani nie odczyta wpisu; na `main`: PR #631) |
| SC-010 cz. A — zgody i usuwanie danych kandydata, bez wysyłania wiadomości | test na fikcyjnych kandydatach: zgody (kanały, godziny, historia) zapisane i respektowane; po żądaniu usunięcia danych nie ma w bazie, plikach CV, raportach i eksportach | ZROBIONE (zgody i historia zapisane i respektowane; po usunięciu nie ma danych w bazie, tekstach CV, raportach i eksportach; migracja 20261127130000 na produkcję po zgodzie właściciela; godziny kontaktu egzekwuje test głosowy, nie ten; SC-010c: ekran retencji mówi, gdy danych kandydata nie da się wczytać, zamiast „nie znaleziono strony” — ZROBIONE, issue #816; SC-010d: czynności retencji mówią właścicielowi o chwilowym błędzie zamiast „tylko dla właściciela firmy” — ZROBIONE, issue #844; SC-010e: zatwierdzenie i anulowanie usunięcia oraz harmonogram retencji też mówią o chwilowym błędzie zamiast „tylko dla właściciela firmy” — ZROBIONE, issue #861) | PR #618, PR #626, PR #821, PR #853, PR #866 |
| SC-001 — aplikacja się uruchamia, strona działa, jest połączenie z bazą | punkt w końcowym teście całej aplikacji przechodzi; bez osobnego zadania | DO ZROBIENIA (w końcowym teście) | — |

SC-010 cz. B (prawdziwe wysyłki wiadomości) — wstrzymane; termin powrotu wskaże właściciel (każda prawdziwa wysyłka wymaga jego zgody).

### R1. Test kompetencji dla kandydata (etap 2)

Rekruter wybiera dla rekrutacji: zatwierdza zadania sam albo testy generują się i wychodzą
automatycznie. W obu trybach test dostaje tylko kandydat z shortlisty (reguła R1, pilnowana w bazie).

Przegląd 26.11.2026: to SC-014. Gotowe, gdy test końcowy obu trybów (ręczny i automatyczny)
przechodzi od wysłania testu do wyniku u rekrutera i w raporcie. Następne kroki po R0.

| Krok | Status | Dowód |
|---|---|---|
| C1–C5 — dane, podejścia i limity, wydawanie dostępu, strona kandydata (za flagą), ocena człowieka z cytatami | ZROBIONE | PR #273 |
| C6 — AI układa wspólne zadanie, rekruter zatwierdza | ZROBIONE | PR #285, #291, #293, #296, #322, #326, #332, #358 |
| C6 — pytania indywidualne z luk w CV kandydata z shortlisty | ZROBIONE (podgląd, tylko odczyt) | PR #490, #507 |
| Reguła R1 w bazie | ZROBIONE | PR #273 |
| Tryb automatyczny w bazie (`auto_release`) | ZROBIONE | PR #291 |
| Przełącznik rekrutera „zatwierdzam sam” / „automatycznie” na ekranie | ZROBIONE | PR #497 |
| Automatyczne wysłanie testu kandydatowi w trybie automatycznym | W TOKU (dostęp bez kliknięcia rekrutera; realna wysyłka do kandydata nadal zamknięta) | PR #510, PR #517, PR #545 |
| Włączenie testu kompetencji w Preview i przejście całej ścieżki | W TOKU (strona kandydata na Preview działa: 26.11.2026 kandydat z linkiem przeszedł przez pośrednika wejście, rozpoczęcie, szkic i wysłanie odpowiedzi, kod jest jednorazowy, kryteriów oceny nie widać — po poprawkach z PR #602 i #603; 26.11.2026 krok 8b PASS: sekcja testu kompetencji widoczna na raporcie kandydata, na koncie testowym rekrutera w Preview; zostaje krok 3a — NOT RUN, bo na Preview brak klucza dostawcy AI, decyzja właściciela; 18.12.2026 jeden test końcowy obu trybów w bazie z atrapą AI: SC-014a, ręczny i automatyczny od zadania do sekcji raportu, shortlista i brak pakietu odmowa; SC-014b: właściciel lub rekruter zapisuje na ekranie kandydata, że wycofał się on z jednej rekrutacji — kod i test w bazie gotowe, issue #706, PR #713; SC-014c: ekran testu mówi, że osoby nie ma na shortliście, prowadzi do jej dodania i wspomina o odwołaniu dostępu tylko wtedy, gdy jest co odwołać — ZROBIONE, issue #714, PR #719; SC-014d: termin odpowiedzi na test pokazany po polsku, w czasie polskim — ZROBIONE, issue #717, PR #720; SC-014e: na liście testów wydanych automatycznie termin rozpoczęcia jest po polsku, w czasie polskim — ZROBIONE, issue #721, PR #724; SC-014f: strona kandydata pokazuje termin testu w czasie polskim — ZROBIONE, issue #726, PR #733; SC-014g: lista kandydatów w rekrutacji pokazuje status, w tym „Wycofany” — ZROBIONE, issue #741, PR #748; SC-014h: pytania indywidualne w zakończonym procesie mówią, dlaczego ich nie ma — ZROBIONE, issue #755, PR #758; SC-014i: ekran testu w zakończonym procesie mówi, dlaczego nie da się wydać dostępu — ZROBIONE, issue #756, PR #763; SC-014j: ekrany zadań w zamkniętej rekrutacji mówią, dlaczego nie da się dodać ani zmienić zadania — ZROBIONE, issue #760, PR #766; SC-014m: gdy trybu zatwierdzania nie da się odczytać, ekran zadań mówi to i nie pokazuje formularza AI — ZROBIONE, issue #811, PR #817; SC-014n: strona oddanego testu mówi, gdy odpowiedzi nie da się wczytać, zamiast „nie znaleziono strony” — ZROBIONE, issue #812, PR #818; SC-014o: gdy profilu firmy nie da się odczytać, ekran zadań mówi to zamiast ukrywać zadanie z pomocą AI — ZROBIONE, issue #819, PR #824; SC-014p: historia zadania mówi, gdy nie da się sprawdzić, czy wersję przygotowała AI — ZROBIONE, issue #820, PR #825; SC-014q: gdy oddanych testów albo dostępu nie da się wczytać, ekran zadań kandydata mówi to i pozwala ponowić, zamiast „niedostępne w tym środowisku” — ZROBIONE, issue #823, PR #826; SC-014r: gdy przy zapisie oceny testu lub wydaniu dostępu nie da się na chwilę odczytać danych, rekruter czyta, że nic nie zapisano i może spróbować ponownie, zamiast „niedostępne” — ZROBIONE, issue #831, PR #838; SC-014s: gdy przy zapisie oceny testu, obserwacji lub zadania nie da się na chwilę sprawdzić dostępu, rekruter czyta, że nic nie zapisano, a wpisana treść zostaje w formularzu, zamiast ekranu błędu — ZROBIONE, issue #849, PR #856; SC-014t: po odmowie zapisu i po zapisie wybrany tryb zatwierdzania zadań AI zostaje zaznaczony, więc ponowny zapis nie wysyła innego trybu — ZROBIONE, issue #864, PR #872; SC-014u: w profilu metody oceny wybrany poziom i metody zostają po zapisie i po odmowie, a przy chwilowym błędzie sprawdzania dostępu wpisana treść zostaje w formularzu — ZROBIONE, issue #865, PR #878; SC-014v: gdy przy zapisie trybu zatwierdzania lub zleceniu zadania AI nie da się na chwilę wczytać rekrutacji, rekruter czyta, że nic nie zapisano albo nie rozpoczęto, a próba nie zużywa limitu — ZROBIONE, issue #870, PR #879) | test SC-014a: `tests/sc014a-competency-end-to-end-database.test.mjs`, `docs/checks/sc014a-competency-end-to-end-2026-12-18.md` (issue #653, PR #657); ścieżka ręczna przeszła w bazie Preview; zmienne: PR #599; kod przyczyny 503 w logu: PR #601; połączenie przez pooler: PR #602; kontrola uprawnień: PR #603; przejścia: `docs/checks/r1-preview-walk-2026-11-25.md`, `docs/checks/r1-preview-walk-2026-11-26.md` (PR #604), `docs/checks/r1-preview-walk-2026-11-26b.md` |

### R2. Rozszerzony raport kandydata, bez części głosowej (etap 2)

Przegląd 26.11.2026: to SC-015. Zostaje: po R1 jedna pełna próbna rekrutacja i raport FREE
i WERYFIKACJA (oceny, cytaty, historyczne wersje, uprawnienia, wydruk) wskazany w raporcie statusu
do akceptacji właściciela.

Stan 18.12.2026 (SC-015a): przykładowe raporty FREE i WERYFIKACJA z Preview (PDF A4, CSV, zrzuty, dane
fikcyjne, bez nowej analizy AI) są gotowe do akceptacji właściciela — `docs/checks/r2-sample-reports-2026-12-18.md`,
pliki w `docs/checks/sample-reports-r2-2026-12-18/` (PR #658). Uwaga do decyzji: raport FREE pokazuje pustą
sekcję testu kompetencji zamiast informacji o pakiecie (U1 w tym pliku).
SC-015b naprawia U1: firma bez pakietu WERYFIKACJA lub ASSESSMENT CENTER widzi w sekcji testu kompetencji zdanie
o pakiecie zamiast „Kandydat nie ma jeszcze testu kompetencji” (PR #663).
SC-015c: historia etapów, notatek i decyzji oraz oceny zachowań pokazują nazwę autora zamiast identyfikatora
konta — ZROBIONE (issue #722, PR #728).
SC-015d: te same ekrany pokazują godziny z dopiskiem „czasu polskiego” — ZROBIONE (issue #731, PR #738).
SC-015e: historia pobrań raportu (na raporcie kandydata i dla całej firmy) pokazuje godziny z dopiskiem „czasu polskiego” — ZROBIONE (issue #735, PR #742).
SC-015f: raport kandydata otwiera się wprost z listy kandydatów w rekrutacji i z karty kandydata — ZROBIONE (issue #740, PR #746).
SC-015g: raport wycofanego kandydata mówi, że pliku CSV nie da się pobrać, zamiast dawać odnośnik kończący się odmową — ZROBIONE (issue #745, PR #749).
SC-015h: raport zakończonego procesu (na ekranie i w CSV) mówi, dlaczego nie da się zrobić nowej analizy, zamiast twierdzić, że zmieniły się CV albo wymagania — ZROBIONE (issue #747, PR #752).
SC-015i: zapisane grupy zakończonego procesu (rekrutacja, postęp paczki, raport i CSV) mówią, dlaczego nie da się zrobić nowej analizy, zamiast „wymaga ponownej analizy” — ZROBIONE (issue #751, PR #754).
SC-015j: ekran ocen zachowań w zakończonym procesie mówi, co dokładnie blokuje nową ocenę: zgłoszenie, rekrutacja czy stanowisko — ZROBIONE (issue #771, PR #779).
SC-015k: ekran etapów oceny pokazuje status zgłoszenia, w tym „Wycofany” — ZROBIONE (issue #777, PR #782).
SC-015l: dodanie etapu, zapis postępu etapu i ocena zachowania przy chwilowym błędzie odczytu mówią, że nic nie zapisano i można spróbować ponownie, zamiast „nie znaleziono” — ZROBIONE (issue #836, PR #855).
SC-015m: zmiana nazwy, kolejności i usunięcie etapu, przesunięcie kandydata, decyzja człowieka i autozapis notatki przy chwilowym błędzie odczytu mówią, że nic nie zapisano i można spróbować ponownie, zamiast „nie znaleziono” — ZROBIONE (issue #843, PR #880).
SC-015o: po odmowie zapisu status etapu i wybrany etap kandydata zostają na wybranej pozycji — ZROBIONE (issue #859, PR #868).
SC-015n: gdy przy dodaniu etapu, zapisie postępu etapu lub ocenie zachowania chwilowo nie da się sprawdzić dostępu, wpisana treść zostaje w formularzu i można spróbować ponownie, zamiast ekranu błędu — ZROBIONE (issue #850, PR #884).

| Krok | Status | Dowód |
|---|---|---|
| A — opis raportu (CV, test, ćwiczenia, etapy) | ZROBIONE | PR #269, #498 |
| B — wymagania z CV | ZROBIONE | `lib/candidate-report.ts` |
| B — sekcja testu kompetencji | ZROBIONE | PR #496 |
| B — sekcje ćwiczeń i etapów rekrutacji (dane, ekran, wydruk A4) | ZROBIONE | PR #501, #505 |
| C — ekran raportu i wydruk A4 | ZROBIONE | PR #483 |
| D — eksport CSV z rejestrem dostępu, historia eksportów (raport i firma) | ZROBIONE | PR #476, #477, #482 |
| Przejście całego raportu na Preview na danych testowych | ZROBIONE (26.11.2026 na Preview: wymagania z CV, test kompetencji, ćwiczenia, etapy i decyzja, wydruk A4, CSV z rejestrem i historią, B1 i O1 — PASS jako rekruter; widok historii eksportów firmy jako właściciel firmy — PASS na osobnej firmie testowej, w tym brak danych obcych firm i komunikat dla rekrutera; stronicowanie przy 100+ wpisach i wpis byłego członka firmy „former_member” — pokryte testem bazy `tests/company-report-export-history-database.test.mjs` z łańcuchem migracji, fikcyjne dane, w CI w `npm run test:candidate-report-db` (dodane w PR #482; 9/9 PASS lokalnie na PostgreSQL 16, 18.12.2026); nie sprawdzone ręcznie na Preview) | sprawdzenie 18.11.2026; poprawka B1: PR #521; O1 (grupy „nieaktualny”) — PR #520; ponowne sprawdzenie B1 i O1: PR #524; przejście 26.11.2026: `docs/checks/r2-preview-walk-2026-11-26.md`, zrzuty w `docs/checks/screens-r2-2026-11-26/`; widok właściciela 26.11.2026: `docs/checks/r2-preview-walk-2026-11-26b.md`, zrzuty w `docs/checks/screens-r2-2026-11-26b/` (PR #607) |

### R3. Assessment Center — pełny przepływ (etap 3, issue #338)

Przegląd 26.11.2026: to SC-016, po R2. Gotowe, gdy jest zasada, kto może być asesorem, pełna sesja
z dwoma asesorami na fikcyjnych uczestnikach przechodzi od ćwiczeń do raportu, a konto bez pakietu
AC nie ma dostępu (konto z pakietem ma).

| Krok | Status | Dowód |
|---|---|---|
| Arkusze ćwiczeń i raport z dowodów | ZROBIONE | PR #272, #378 |
| Sesja finalistów: dwóch niezależnych asesorów, limit 10 osób, druga próba | ZROBIONE (za flagą `AC_PAIRED_SHEETS_PREVIEW`) | PR #434, #471 |
| Eksport CSV podsumowania sesji i rejestr pobrań | ZROBIONE | PR #480, #486 |
| Asesorzy pokazani z nazwy (etykieta, potem e-mail konta z tej samej firmy) | ZROBIONE | PR #500, #513 |
| Jawne braki dowodów w raporcie i CSV sesji | ZROBIONE | PR #508 |
| Testy równoczesnej pracy asesorów | ZROBIONE | PR #512 |
| Powiązanie z kontami firm, uprawnieniami i kupionym pakietem | W TOKU (konta i uprawnienia zrobione; sesję tworzy i otwiera tylko firma z opłaconym pakietem ASSESSMENT CENTER — pilnowane w bazie; SC-016b: brama pakietu także przy przypisaniu pary asesorów poza sesją, PR #637, migracja wymaga zgody właściciela na produkcji; zakup pakietu AC przez Stripe działa w trybie testowym; SC-016c: ekran pary asesorów pokazuje po polsku komunikat o braku pakietu AC zamiast ogólnego błędu — PR #641; SC-016d: przejście całej sesji na Preview 18.12.2026 PASS — firma z pakietem AC (tryb testowy), dwóch asesorów, 2 fikcyjnych finalistów, arkusze, uzgodnienia, raport, CSV; firma bez pakietu dostaje polski komunikat odmowy — PR #659; zostaje uruchomienie płatności na żywo w R7; SC-016r: audyt odbioru #338 — 15 wierszy PASS, 3 LUKA (brak testu kandydat A kontra B w tej samej firmie, brak testu dowodu negatywnego dla AC, niejasny wymóg o wspólnej bazie Preview), bez dziur w bezpieczeństwie, `docs/checks/sc016r-338-acceptance-audit-2026-12-19.md` (PR #696); SC-016v: historia zadań i historia obserwacji pokazują polską datę i nazwę autora zamiast surowych danych z bazy — ZROBIONE, issue #718, PR #723; SC-016ab: arkusz oceny zadania mówi, czy zapis blokuje rola, czy zakończony proces — ZROBIONE, issue #772, PR #792) | PR #503, #554, #563, #637, #641, #659, #686, #687, #688; issue #338, #274, #283, #636; test końcowy SC-016a (dwóch asesorów, fikcyjni uczestnicy, dostęp tylko z pakietem; luka: pary R13 poza sesją bez bramy pakietu — zamyka SC-016b): PR #633, issue #632, `docs/checks/sc016a-ac-end-to-end-2026-11-27.md`; przejście na Preview: `docs/checks/r3-preview-walk-2026-12-18.md`; SC-016k: druga próba i notatka eksperta zapisywane przez ekran (HTTP, dane syntetyczne, pierwsza wersja bez zmian, dowód zmiany, notatka w raporcie, odmowa dla roli spoza pary i widza, zamknięta sesja) — test `tests/ac-session-second-attempt-http.test.mjs` w `npm run test:ac-session-http`, `docs/checks/r3-second-attempt-http-2026-12-19.md` (PR #683); klik w przeglądarce na Preview z JavaScriptem — NOT RUN; SC-016e: audyt bramek przy sprzedaży na żywo — `docs/checks/sc016e-live-package-gates-2026-12-18.md` (PR #668); SC-016f: ekrany AC i testu kompetencji na produkcji tylko przy włączonej sprzedaży na żywo (flaga domyślnie wyłączona) i tylko dla firmy z opłaconym pakietem, test `tests/sc016e-live-package-gates.test.mjs` (PR #670); SC-016g: teksty sprzedaży (kalkulator, suwak CV, płatności i reklamacje, zapowiedzi pakietów) zgodne z flagą sprzedaży na żywo (PR #672); SC-016h: audyt, czy definicje zadań i obserwacje rekrutera są za pakietem — nie są (działają dla każdej firmy, izolacja firm szczelna); decyzja właściciela 18.12.2026: zostają bez bramki pakietu (`docs/DECYZJE.md`), `docs/checks/sc016h-exercise-package-gates-2026-12-18.md` (PR #678); SC-016j: katalog `docs/cennik-2026-11-02.md` doprecyzowany zgodnie z decyzją właściciela 18.12.2026 (ćwiczenia i obserwacje rekrutera bez pakietu, kolumna „Zadania praktyczne” = sesja AC z dwoma asesorami) — ZROBIONE (PR #681); SC-016l: druga próba i notatka eksperta klikane w przeglądarce na Preview 19.12.2026 — PASS (pierwsza wersja bez zmian, dowód zmiany, notatka w raporcie, odmowa dla roli spoza pary i widza, zamknięta sesja bez zapisu; obserwacja O1: formularz uzgodnienia widoczny po zamknięciu, zapis odrzucony), `docs/checks/r3-preview-second-attempt-2026-12-19.md` (PR #685); SC-016m: O1 poprawione — po zamknięciu sesji formularze „Uzgodnienie ocen” i „Odpowiedź na zapis uzgodnienia” są ukryte, asesor widzi „Sesja jest zamknięta — zapis nie jest możliwy.”, zapis nadal odrzuca baza; test w `tests/ac-session-second-attempt-http.test.mjs` — ZROBIONE (PR #686); SC-016n: obserwacja O3 — polska strona „Nie znaleziono strony” zamiast angielskiej 404 (ta sama treść dla braku strony i braku dostępu) — ZROBIONE (PR #687); SC-016o: obserwacja O1 z przejścia 18.12.2026 — firma bez pakietu AC widzi komunikat o braku pakietu od razu na ekranie przypisania pary asesorów zamiast formularza (baza nadal odrzuca), test `tests/sc016o-pair-package-message.test.mjs` w `npm run test:assessments` — ZROBIONE (PR #688); SC-016p: macierz kryteriów odbioru #276 — każde kryterium z dowodem (testy, przejścia na Preview, PR), twardych luk brak, uwagi U1–U3; obserwacja O2 (formularze pierwszej próby i poprawionej pracy dla całego zespołu) zgodna z kontraktem ról, bez zmiany uprawnień, `docs/checks/sc016p-ac-acceptance-matrix-2026-12-19.md` — ZROBIONE (PR #689); SC-016q: poprawki O1 (#686, #688) i limit 10 finalistów sprawdzone w przeglądarce na Preview 19.12.2026 — PASS (zamknięta sesja bez formularzy uzgodnienia i odpowiedzi, komunikat „Sesja jest zamknięta — zapis nie jest możliwy.”; firma bez pakietu AC widzi komunikat od razu zamiast formularza przypisania asesorów; sesja z 10 finalistami, 11. odrzucony po polsku, zalecenie 5–6 widoczne), `docs/checks/r3-preview-o1-u3-2026-12-19.md` — ZROBIONE (PR #692); SC-016s: test, że kandydat nie odczyta ani nie zapisze podejścia innego kandydata tej samej firmy i rekrutacji (luka L1 z audytu #338) — ZROBIONE (PR #698); SC-016t: test pilnujący, że finalista AC (kandydat) nie ma dostępu do danych sesji AC ani kluczy ocen (luka L2 z audytu #338) — ZROBIONE (PR #697); SC-008b: finalistka usunięta z shortlisty na Preview 21.12.2026 — baza blokuje dalsze zapisy AC, ale ekran szkicu sesji o tym nie mówi (F1), `docs/checks/r3-r1-preview-shortlist-walk-2026-12-21.md`; SC-016u: ekran sesji AC oznacza finalistę spoza shortlisty (szkic i otwarta sesja), ostrzega przed otwarciem, a odmowa zapisu podaje przyczynę — ZROBIONE (issue #710, PR #712); SC-016w: przy przypisywaniu pary i porównaniu arkuszy asesorzy są pokazani z nazwy — ZROBIONE (issue #725, PR #729); SC-016x: ekran sesji AC i porównanie arkuszy pokazują godziny z dopiskiem „czasu polskiego” — ZROBIONE (issue #730, PR #739); SC-016y: ekran sesji AC w zamkniętej rekrutacji mówi, dlaczego nie da się nic zapisać, i nie pokazuje „Zamknij sesję” — ZROBIONE (issue #761, PR #765); SC-016z: ekran sesji AC mówi, że zgłoszenie finalisty jest zakończone, i nie pokazuje dla niego formularzy zapisu — ZROBIONE (issue #762, PR #768); SC-016aa: „Dodaj finalistę” na ekranie sesji AC nie proponuje osoby z zakończonym zgłoszeniem i podaje powód — ZROBIONE (issue #769, PR #770); test `tests/sc016ab-exercise-sheet-locked.test.mjs`; SC-016ac: niezależny arkusz asesora mówi, co dokładnie zamknęło proces, także właścicielowi przed przypisaniem asesorów — ZROBIONE (issue #791, PR #797); SC-016ad: ekran sesji AC i jej CSV pokazują nazwiska finalistów także przy kilkuset kandydatach i mówią, gdy nazwisk nie da się wczytać — ZROBIONE (issue #795, PR #800); SC-016ae: szkic sesji AC pokazuje do wyboru wszystkie ćwiczenia AC rekrutacji i mówi, gdy ćwiczeń nie da się wczytać lub odczytać — ZROBIONE (issue #799, PR #806); SC-016af: ekran sesji AC czyta całą shortlistę i statusy zgłoszeń także przy kilkuset osobach, więc finalista nie jest błędnie oznaczony jako osoba spoza shortlisty — ZROBIONE (issue #804, PR #810); SC-016ag: gdy listy asesorów nie da się wczytać, sesja AC mówi to, zamiast twierdzić, że brakuje asesorów — ZROBIONE, issue #815, PR #822; SC-016ah: gdy sesji AC nie da się na chwilę odczytać, ekran i plik CSV mówią to, zamiast twierdzić, że sesje nie są jeszcze dostępne — ZROBIONE, issue #827, PR #832; SC-016ai: gdy pary asesorów albo ich arkuszy nie da się na chwilę odczytać, ekran zadania mówi to i pozwala ponowić, zamiast twierdzić, że arkusze są niedostępne — ZROBIONE, issue #828, PR #833; SC-016aj: gdy przy oddawaniu arkusza asesora nie da się na chwilę odczytać danych, asesor czyta, że nic nie zapisano i że treść zostaje w formularzu, zamiast polecenia odświeżenia strony — ZROBIONE, issue #829, PR #839; SC-016ak: gdy przy zapisie w sesji AC sesji nie da się na chwilę odczytać, ekran mówi, że nic nie zapisano i można spróbować ponownie, zamiast „nie znaleziono sesji” — ZROBIONE, issue #830, PR #840; SC-016al: gdy przy przypisaniu asesorów, oddaniu arkusza albo zapisie w sesji AC nie da się na chwilę wczytać firmy, zgłoszenia lub rekrutacji, ekran mówi, że nic nie zapisano i można spróbować ponownie, a wpisana treść zostaje w formularzu, zamiast strony błędu — ZROBIONE, issue #851, PR #885; SC-016am: gdy przypisanie dwóch asesorów zostanie odrzucone, wybrane osoby zostają zaznaczone w formularzu i ponowna próba wysyła wybór użytkownika, a nie pierwsze dwie osoby z listy — ZROBIONE, issue #860, PR #886 |

### R4. Oferta na stronie (etap 2)

Zmiana treści strony; nie zmienia integracji płatności, przepływu zakupu, cen w katalogu ani stanów
zamówień.

| Krok | Status | Dowód |
|---|---|---|
| WERYFIKACJA i ASSESSMENT CENTER widoczne na stronie, z opisem i dopiskiem „nie można jeszcze kupić”, bez wzmianki o bocie | ZROBIONE | PR #489 |
| Gwarancja wyniku PRESELEKCJI w regulaminie i na stronie oferty | ZROBIONE | PR #494 (issue #492) |

### R5. Kalkulator wyceny (SC-PRICING-W1…W4)

Zamrożenie ścieżki płatności zdjęte 19.11.2026 (`docs/DECYZJE.md`). Ceny wyłącznie według `docs/cennik-2026-11-02.md`.

| Krok | Status | Dowód |
|---|---|---|
| W1 + W2 — audyt źródeł cennika i katalog cen w bazie | ZROBIONE | PR #265 |
| W2b — suwak liczby CV co 5 | ZROBIONE (za flagą PRICING_CV_SLIDER_ENABLED, domyślnie wyłączoną; serwer przy zamówieniu sprawdza liczbę CV: co 5, w granicach pakietu, zgodna z liczbą pakietów, inaczej odmowa z polskim komunikatem; przy włączonej fladze formularz zakupu wysyła też wybraną pulę CV, a odmowę serwera pokazuje po polsku; przy wyłączonej formularz działa jak dotąd) | PR #286 (część 1), część 2: PR #552, walidacja na serwerze: PR #574, formularz zakupu: PR #577 |
| W3, W4 — publiczny cennik z katalogu, za wyłączoną flagą | ZROBIONE (W3 i W4 za wyłączonymi flagami PRICING_PAID_OPTIONS_ENABLED i PRICING_PUBLIC_CATALOG_ENABLED; włączenie flag — decyzja właściciela, TAK/NIE z liczbami przed i po) | W3: PR #557, W4: PR #559 |

### R6. Voicebot — równolegle z R1–R3 (od 18.11.2026)

Przegląd 26.11.2026: SC-011 i SC-012 — budowa trwa bez zmian (korekta właściciela 26.11.2026,
22:10). SC-013 (ocena treści rozmów) zostaje wstrzymane.

Docelowo w każdym pakiecie: FREE 1 próbna rozmowa, PRESELEKCJA 10, WERYFIKACJA 10, ASSESSMENT CENTER 10;
po wykorzystaniu puli klient będzie mógł dokupić kolejne rozmowy — cena, wielkość dodatkowej puli,
ważność i sposób zakupu NIEUSTALONE (decyzja 20.11.2026, `docs/DECYZJE.md`). Pula z pakietu jest ważna
3 miesiące, jak pakiet CV. Limit kosztu 50 zł/mies. zostaje na czas testów; przed pokazaniem
voicebota klientom wraca do decyzji właściciela (przy 15 zł rezerwacji na rozmowę to ok. 3 rozmowy
miesięcznie łącznie, a pakiet ma 10). Limity rozmów i analiz
CV są odrębne; limity CV bez zmian. Do czasu, aż działa i właściciel zatwierdzi uruchomienie,
niewidoczny dla klientów.
Od 18.11.2026 prowadzony równolegle z R1–R3 (decyzja w `docs/DECYZJE.md`). Część dotykająca
katalogu pakietów jest odblokowana (19.11.2026). Płatny dostawca rozmów (Retell) dozwolony do 50 zł
miesięcznie, z limitem pilnowanym w aplikacji (decyzja 19.11.2026, `docs/DECYZJE.md`).

| Krok | Status | Dowód |
|---|---|---|
| Architektura i MVP rozmowy (dawne SC-011, SC-012) | W TOKU (sprawdzone 18.11.2026) | audyt PR #526, `docs/checks/r6-voice-audit-2026-11-18.md`: fundamenty działają tylko na sztucznym dostawcy i bazie testowej; brakuje migracji, webhooka, połączenia z Retell i ekranu (R6-1a…1e). R6-1a/1b: PR #527; R6-1b cz. 2: PR #530; R6-1c: PR #529; R6-1d: PR #528; R6-1c cz. 2: PR #531; R6-1c cz. 3: PR #533; R6-1c cz. 4: PR #534; R6-1c cz. 5: PR #535; R6-1c cz. 6: PR #536; R6-1c cz. 7: PR #539; R6-1c cz. 8: PR #540; transkrypt w podglądzie (#542): PR #543; R6-1e (webhook Retell w Preview, domyślnie wyłączony): PR #584; R6-1e cz. 2 (rola bazy dla webhooka, migracja): PR #585; SC-011a: podgląd scenariusza rozmowy mówi „shortlista”, tak jak reszta ekranów — ZROBIONE, issue #732, PR #737; SC-011b: gdy przy sprawdzaniu zlecenia rozmowy nie da się na chwilę sprawdzić dostępu, panel (tylko podgląd, niewidoczny dla klientów) mówi to zamiast ekranu błędu — ZROBIONE, issue #889, PR #897 |
| Podpięcie do limitów pakietów (FREE 1; PRESELEKCJA, WERYFIKACJA, AC po 10) | W TOKU (przyznanie puli przez operatora gotowe; sprawdzanie limitu, rezerwacja, rozliczenie i zwrot nieodbytej rozmowy gotowe i potwierdzone testem bazy, także przy równoległych zleceniach; pula z pakietu przyznawana automatycznie osobno dla każdego pakietu, bez podwójnego przyznania, oraz przygotowane, nieużywane miejsce na dokupione rozmowy — ważność puli 3 miesiące jak pakiet CV (decyzja 20.11.2026, 18:31) — w PR #553 (scalenie do `integration` zatwierdzone przez właściciela 20.11.2026, 18:31, po przeglądzie); poprawka: zakup kilku pakietów jedną płatnością lub jednym zamówieniem daje 10 rozmów za każdy pakiet (wcześniej 10 za całą płatność), bez podwójnego przyznania — PR #572; na ekranie rekrutera (tylko podgląd, niewidoczny dla klientów) przycisk zlecenia rozmowy pokazuje pozostałą pulę i jasny komunikat, gdy pula jest pusta albo miesięczny limit 50 zł blokuje nowe rozmowy — PR #573; poprawka: jeden pakiet WERYFIKACJA lub AC kupiony przez Stripe z dodatkowymi CV daje 10 rozmów (nie 20) i jest liczony jako ten pakiet, nie jako PRESELEKCJA — PR #586; zostaje: rezerwacja i prawdziwe zlecenie rozmowy z tego ekranu, gdy właściciel otworzy prawdziwe rozmowy, oraz zakup dodatkowych rozmów po decyzji o cenie) | PR #532, PR #544, PR #553, PR #572, PR #573, PR #586 |

### R7. Płatności Stripe w tym repozytorium (od 19.11.2026)

Decyzja 19.11.2026 (`docs/DECYZJE.md`): Stripe zamiast Przelewy24, to samo konto KTIG Consulting co
`skillcheck-preselekcja`. Prawdziwe pieniądze dopiero po wpisaniu kluczy na żywo przez właściciela.

Przegląd 26.11.2026: to SC-019. Sklep WERYFIKACJI i ASSESSMENT CENTER zostaje w core (korekta
właściciela 26.11.2026, 22:10); bez połączenia ze sklepem `skillcheck-preselekcja`. Gotowe, gdy na
fikcyjnej firmie przechodzi: zakup (tryb testowy Stripe) → zapłata → otwarty właściwy pakiet
i limity → wykorzystanie; bez zakupu dostępu nie ma.

| Krok | Status | Dowód |
|---|---|---|
| Zdjęcie `PAYMENT_PATH_FREEZE` z publikatora (`.github/workflows/auto-release.yml`) i testów polityki wydań | ZROBIONE (zamrożenie usunięte w całości: `PAYMENT_PATH_FREEZE` i `PAYMENT_CONTENT_FREEZE`; zostaje tylko blokada kodu, który rusza pieniądze lub faktury — `PAYMENTS`; na `main` od promocji PR #566, 21.11.2026) | kod: PR #564, zasady: PR #565, na `main`: PR #566 |
| Zakup PRESELEKCJI, WERYFIKACJI i ASSESSMENT CENTER przez Stripe Checkout (wzór: `skillcheck-preselekcja`), ceny z `docs/cennik-2026-11-02.md`, domyślnie wyłączony do czasu kluczy | W TOKU (PRESELEKCJA w całych pakietach po 60 CV, WERYFIKACJA i ASSESSMENT CENTER po jednym pakiecie; tylko tryb testowy, domyślnie wyłączone; opłacony pakiet AC pozwala utworzyć sesję AC; wygasła, nieopłacona sesja płatności zamyka zamówienie bez przyznania pakietu i firma może kupić ponownie — PR #578 (wymaga migracji w bazie po zatwierdzeniu przez właściciela); adres płatności Stripe z fragmentem `#…` przyjmowany (poprawka Codex P1 z #566) — PR #580; dopłata za CV ponad pulę bazową dla WERYFIKACJI i ASSESSMENT CENTER (co 5 CV, do 150 CV, 0,16 zł netto za każde dodatkowe CV, np. WERYFIKACJA 100 CV = 622,87 zł) działa za flagą PRICING_CV_SLIDER_ENABLED w trybie testowym — PR #581 (wymaga migracji w bazie po zatwierdzeniu przez właściciela); zamówienie, którego sesja Stripe wygasła, zanim aplikacja zdążyła ją zapisać (utracona odpowiedź Stripe), też się zamyka bez przyznania pakietu i nie blokuje kolejnego zakupu (poprawka Codex P2 z #566) — PR #582; test kompetencji tylko z pakietem WERYFIKACJA lub ASSESSMENT CENTER (SC-019b) — PR #639 (migracja wymaga zgody właściciela na produkcji); bez faktur) | PR #556, #563, #578, #580, #581, #582, #583; test końcowy SC-019a: PR #635 |
| Prawdziwe płatności Stripe (konto KTIG), faktura VAT z Fakturowni po opłaceniu i faktura korygująca po zwrocie (istniejące zmienne `FAKTUROWNIA_*`), zapis `STRIPE_WEBHOOK_SECRET` w Vercelu przez sesję wykonawcy tylko dla tego zadania (decyzja właściciela 20.11.2026, 18:29, punkt 5, `docs/DECYZJE.md`) | W TOKU (kod w PR #591, na `main` od promocji PR #594 (21.11.2026): prawdziwe płatności tylko za PRESELEKCJĘ, na skillcheck.pl, przy włączonej sprzedaży `SC19_PACKAGES_ENABLED` i działającej Fakturowni; WERYFIKACJA i ASSESSMENT CENTER za prawdziwe pieniądze „wkrótce”; jedna faktura VAT na płatność, bez faktury za zakup kontrolny KTIG; faktura korygująca po zwrocie; zwrot nie zmniejsza puli CV automatycznie; jednorazowy endpoint konfiguracji Stripe; panel operatora pokazuje faktury i korekty do sprawdzenia oraz opłacone zamówienia bez faktury — PR #597; migracje wgrane na produkcję przez właściciela 25.11.2026 (uruchomienie `db-migrate-production` nr 19, produkcja ma wszystkie 112 migracji z `main`); zostaje: wpisanie sekretu webhooka, włączenie sprzedaży; SC-019c (issue #656): kod sprzedaży WERYFIKACJI i ASSESSMENT CENTER za prawdziwe pieniądze z fakturą VAT i korektą po zwrocie — za nową flagą `SC19_LIVE_EXTENDED_PACKAGES_ENABLED`, domyślnie wyłączoną (bez flagi oba pakiety dalej „wkrótce”); migracja wymaga zgody właściciela na produkcji, włączenie sprzedaży to decyzja właściciela; SC-019d (issue #671): opis i dostępność obu pakietów w jednorazowej konfiguracji Stripe idą za tą samą flagą, a sprawdzenie stanu pokazuje, czy istniejące produkty w Stripe mają aktualny opis — kod gotowy; zmiana opisów istniejących produktów na żywo tylko po osobnej zgodzie właściciela; SC-019e (issue #590, PR #679): audyt korekty po zwrocie — warunki spełnione albo działające zgodnie z przejrzanym PR #591, luka: korekta bez sprawdzenia, czy zwrot się udał (`refund.updated`), `docs/checks/sc019e-refund-correction-590-2026-12-18.md`; SC-019f (PR #680): korekta tylko na zwroty, które Stripe potwierdził jako udane (suma udanych zwrotów z API Stripe, także po `refund.updated`), przy zwrocie bez faktury dalej najpierw faktura — kod gotowy, zasady korekt zatwierdzone przez właściciela 19.12.2026 (`docs/DECYZJE.md`), scalone do `integration` w PR #680, na `main` od promocji PR #690 (19.12.2026); dopisanie `refund.updated` do istniejącego webhooka na żywo w Stripe — zgoda właściciela 19.12.2026 (`docs/DECYZJE.md`), wykonanie NOT RUN) | PR #591, #594, #597, #599; SC-019c: PR #664; SC-019d: PR #674; SC-019e: PR #679; SC-019f: PR #680 |
| Usunięcie kodu Przelewy24 | ZROBIONE (część 1: kod płatności, trasy, panel operatora i ekran zakupu bez Przelewy24; cz. 2 (teksty stron): PR #567 — teksty stron publicznych i kalkulatora mówią o Stripe; cz. 3 (dokumenty prawne): PR #570 — regulamin i polityka prywatności nazywają Stripe, wersja zgody r4, także w wersji .docx; archiwalne dokumenty P24 w `docs/` oznaczone jako nieaktualne: PR #571; cz. 4 (komponent zakupu): PR #575 — usunięte martwe gałęzie Przelewy24 w komponencie zakupu (sandbox, kody P24, tekst PayPro); cz. 5 (CI): PR #576 — usunięte wpisy nieistniejących plików Przelewy24 z workflow płatności; cz. 6 (polityka prywatności § 6 — Stripe wśród dostawców poza EOG, także w .docx): PR #579; testy pilnujące, że kod Przelewy24 nie wraca, zostają) | PR #562, PR #567; dokumenty prawne: PR #570; dokumentacja archiwalna: PR #571; komponent zakupu: PR #575; CI: PR #576; polityka prywatności § 6: PR #579 |
| Limit kosztu rozmów voicebota 50 zł miesięcznie w aplikacji (blokada nowych rozmów i powiadomienie właściciela) | W TOKU (blokada w bazie i alert dla właściciela w bazie; każda rozmowa rezerwuje 15 zł, czyli jej najwyższy możliwy koszt, więc limitu nie da się przekroczyć także bez rozliczenia rzeczywistych kosztów — przy obecnej rezerwie mieszczą się 3 rozmowy w miesiącu; usunięcie danych kandydata nie zmienia miesięcznej sumy; rzeczywisty koszt rozmowy z webhooka Retell (call_analyzed, przeliczony po stałym kursie 4,50 zł/USD) zastępuje rezerwę raz na rozmowę, a koszt wyższy niż rezerwa blokuje resztę miesiąca; alert dla właściciela jest widoczny w panelu operatora „Koszty AI i marża” razem z limitem, kosztem od początku miesiąca i informacją, czy nowe rozmowy są wstrzymane (PR #568); zostaje zewnętrzne powiadomienie (e-mail) — to nowa prawdziwa wysyłka i wymaga zgody właściciela) | PR #558, PR #561, PR #568 |
| SC-019g: gdy przy aktywacji pakietu FREE chwilowo nie da się wczytać firmy, właściciel wraca na stronę pakietów i czyta, że pakiet nie został aktywowany i może spróbować ponownie, zamiast ekranu błędu | ZROBIONE | issue #875, PR #887 |
| SC-019h: przy zamówieniu z katalogu i jego anulowaniu właściciel czyta o chwilowym błędzie, że nic nie zmieniono albo że trzeba sprawdzić listę zamówień, zamiast „oferta zmieniła się” lub ekranu błędu | ZROBIONE | issue #882, PR #892: `tests/sc019h-catalog-order-errors.test.mjs` |

### R8. White-label — SkillCheck pod marką klienta (SC-020, issue #21; równolegle, niższy priorytet)

Nie przepisywać istniejącego kodu. Bez nowych kosztów (domeny testowe tylko darmowe lub już
posiadane; inaczej pytanie do właściciela). Wycena — decyzja właściciela, poza tym repozytorium.

| Krok | Gotowe, gdy | Status | Dowód |
|---|---|---|---|
| Dwie fikcyjne firmy z własnym logo, kolorami, raportem i adresem strony na Preview | test końcowy dwóch marek przechodzi: każda firma widzi tylko swoją markę i swoje dane | W TOKU (automatyczny test dwóch fikcyjnych marek gotowy i zielony na PostgreSQL 16 — baza i prawdziwy serwer aplikacji: każda firma na swoim adresie widzi tylko swoje logo, kolory, raport i dane, w tym dowód negatywny, że kontrola wykrywa wyciek; wycieku nie wykryto; przejście na samym Preview NOT RUN — adres strony klienta wymaga prawdziwej domeny ustawionej w DNS, a darmowej lub posiadanej domeny testowej nie ma) | issue #627, PR #629: `tests/white-label-two-brands-database.test.mjs` w `npm run test:white-label-db`, `tests/white-label-two-brands-http.test.mjs` w `npm run test:white-label-http` (CI) |
| SC-020b: formularz marki po odmowie zapisu | po odmowie albo chwilowym błędzie wpisane teksty, kolory i wybory zostają w formularzu szkicu marki, a ponowny zapis je wysyła | ZROBIONE | issue #876, PR #893: `tests/sc020b-brand-draft-reset.test.mjs` |
| Instrukcja uruchomienia dla nowego klienta (co klient ustawia w swojej domenie) | plik w `docs/` | ZROBIONE (plik `docs/white-label-uruchomienie.md`, scalone PR #620; rekord TXT, weryfikacja, marka, kroki operatora; niezaimplementowane i niepotwierdzone punkty opisane w pliku, m.in. CNAME/A i dodanie domeny w Vercel po stronie właściciela (produkcja) / operatora (Preview), wysyłka z domeny klienta) | PR #620 |
| SC-020c: chwilowy błąd sprawdzania dostępu na ekranie domen | przy dodaniu, sprawdzeniu, włączeniu, wyłączeniu i odwołaniu domeny właściciel zostaje na ekranie domen i czyta, że nic nie zmieniono i może spróbować ponownie, zamiast ekranu błędu | ZROBIONE | issue #883, PR #891: `tests/sc020c-domain-access-read-errors.test.mjs` |
| SC-020d: chwilowy błąd sprawdzania dostępu przy plikach i wersjach marki | przy wgraniu pliku marki, publikacji i przywróceniu wersji właściciel zostaje na stronie marki i czyta, że nic nie zmieniono i może spróbować ponownie, zamiast ekranu błędu | ZROBIONE | issue #890, PR #901: `tests/sc020d-brand-access-read-errors.test.mjs` |

### R9. Kontrola kosztów AI i wybór modelu (SC-021, issue #81; równolegle, niższy priorytet)

| Krok | Gotowe, gdy | Status | Dowód |
|---|---|---|---|
| Test na dwóch fikcyjnych firmach na Preview: koszt każdego zlecenia, limity budżetu, ostrzeżenie, rozdzielenie budżetów, wybór modelu | test końcowy przechodzi; policzone koszty różnią się od rachunku dostawcy AI o mniej niż 5% | W TOKU (część bez klucza AI przetestowana na PostgreSQL 16 z atrapą dostawcy: koszt każdej próby, ostrzeżenie 80% i blokada 100%, rozdzielenie firm, wybór modelu, zgodność z rachunkiem syntetycznym; zostaje przejście na Preview z prawdziwym kluczem i porównanie z rachunkiem dostawcy — oba NOT RUN, zob. „Czeka na właściciela”) | PR #699: `tests/sc021a-ai-cost-two-companies-database.test.mjs` w `npm run test:ai-budget-db` (CI), `docs/checks/sc021a-ai-cost-two-companies-2026-12-21.md` |
| Włączenie na produkcji przed pierwszą płatną sprzedażą | mechanizm włączony; zmiana ustawień produkcji tylko za zgodą właściciela | DO ZROBIENIA | — |

## Wstrzymane do pierwszej sprzedaży

Nie podejmować i nie proponować (warunek powrotu w nawiasie): SC-017 Quality of Hire (rozpoczęta
sprzedaż i realne dane z rekrutacji klientów); SC-018 talent pool (zrobione R0 SC-010 cz. A
i działające R0–R3); SC-013 analiza treści rozmów (do pierwszej sprzedaży); SC-010 cz. B prawdziwe
wysyłki wiadomości (termin wskaże właściciel); chatbot informacyjny (SC-022).

## Rejestr numerów SC (przegląd 26.11.2026)

| SC | Gdzie | Stan decyzji |
|---|---|---|
| SC-000 | — | numer pusty („nieodnalezione”), bez zadań |
| SC-001 | R0 (końcowy test) | bez osobnego zadania |
| SC-002–SC-010 cz. A | R0 | teraz, najpierw |
| SC-010 cz. B | Wstrzymane | termin powrotu wskaże właściciel |
| SC-011, SC-012 | R6 | budowa trwa |
| SC-013 | Wstrzymane | do pierwszej sprzedaży |
| SC-014 / SC-015 / SC-016 | R1 / R2 / R3 | teraz, po R0, w tej kolejności |
| SC-017, SC-018 | Wstrzymane | warunki wyżej |
| SC-019 | R7 | sklep w core |
| SC-020 / SC-021 | R8 / R9 | równolegle, niższy priorytet |

## Poza tym repozytorium

Sprzedaż FREE i PRESELEKCJI oraz Stripe: `krzysztofsyska/skillcheck-preselekcja` (etap 1).
W `skillcheck-core` zamrożenie ścieżki płatności zdjęte 19.11.2026 — zob. R7.

## Utrzymanie wydań

Tylko otwarte zadania, bez których gotowa funkcja nie może wejść na produkcję.

| Zadanie | Status | Dowód |
|---|---|---|
| [#369](https://github.com/krzysztofsyska/skillcheck-core/issues/369) — polityka wydań i automatyczny publikator | W TOKU (publikator działa, issue otwarte) | `.github/workflows/auto-release.yml`; wstrzymanie #681: [`docs/checks/auto-release-hold-681-2026-12-19.md`](checks/auto-release-hold-681-2026-12-19.md) (PR #682) |
| [#461](https://github.com/krzysztofsyska/skillcheck-core/issues/461) — wdrożenie screening-worker razem z wydaniem; do końca obowiązuje bramka `WORKER_DEPLOY_REQUIRED` | W TOKU (etap 1 scalony) | PR #465 |
| [#491](https://github.com/krzysztofsyska/skillcheck-core/issues/491) — publikator sam wgrywa bezpieczne migracje (droga B) | W TOKU (publikator scalony; reguła 1 w `AGENTS.md` uzgodniona z drogą B 05.12.2026; nieaktywne: brak sekretu `auto-migrate` i tokenu Supabase w `agent-control`; token dopiero po zadaniu T1, bo dziś włączyłby też wdrożenie workera) | PR #499; `docs/sc-ops-420-491-produkcja-i-droga-b.md` |

## Porządki przyspieszające pracę (17.11.2026)

| Zadanie | Status | Dowód |
|---|---|---|
| J3 — usunięcie starego automatu z czasów Cursora (`tools/agent-pipeline`, workflowy `agent-*.yml`, `.cursor/rules`, polecenia dla Cursora w `docs/`); instrukcje AGENTS/CLAUDE już uporządkowane w tym PR | ZROBIONE (po scaleniu PR #514) | PR [#514](https://github.com/krzysztofsyska/skillcheck-core/pull/514): usunięte 116 plików starego kontrolera; zostały tylko pliki używane przez `checks.yml`, `agent-gates.yml`, `sales-release-scope.yml` i `auto-release.yml` |

## Czeka na właściciela (przy komputerze)

Rzeczy, których agent nie może zrobić sam. Szczegóły i linki są w podanych issue.

| Sprawa | Gdzie |
|---|---|
| Zmiana sekretu `request_secret_current` (rotacja z audytu bezpieczeństwa) | issue [#420](https://github.com/krzysztofsyska/skillcheck-core/issues/420); hasło bazy produkcyjnej zmienione i potwierdzone 16.11.2026 (przebieg 43919976736); procedura: `docs/sc-ops-420-491-produkcja-i-droga-b.md`, sekcja 3 |
| Sekret i środowisko dla automatycznego wgrywania migracji (droga B) — po scaleniu PR #499 | issue [#491](https://github.com/krzysztofsyska/skillcheck-core/issues/491); stan i kolejność (sekret nocnej próby, `auto-migrate`, token po T1): `docs/sc-ops-420-491-produkcja-i-droga-b.md`, sekcje 4, 5 i 7 |
| Klucz dostawcy AI na Preview (nowy koszt) — potrzebny do R0 SC-005, R1 krok 3a i R9 | R1, R0, R9 w tym pliku |
| Akceptacja przykładowych raportów (R0 SC-009, R2) | raport statusu |
