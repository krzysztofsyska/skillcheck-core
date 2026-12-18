# SC-OPS #420 / #491 — dostęp do produkcyjnej bazy, droga B i sekrety (stan na 05.12.2026)

Zadanie: „Utrzymanie wydań” w `docs/ROADMAP.md`, issue
[#420](https://github.com/krzysztofsyska/skillcheck-core/issues/420) i
[#491](https://github.com/krzysztofsyska/skillcheck-core/issues/491). Zakres: **tylko
dokumentacja**. Ten dokument nie zmienia kodu, workflow, ustawień, sekretów ani bazy. Rzeczy, które
wymagają zmiany kodu lub workflow, są opisane w sekcji 9: zadanie T1 (część istniejącej pozycji
#491 w `docs/ROADMAP.md`) i propozycje T2–T7, które **nie są zadaniami agentów**, dopóki właściciel
nie wpisze ich do `docs/ROADMAP.md`.

Źródło prawdy o stanie wydań to git, PR-y i issue. Ten dokument opisuje stan sprawdzony 05.12.2026
na gałęzi `integration` (commit `18430997e228d2699c0066fb8bbaca948619497f`) i w przebiegach
GitHub Actions z tego dnia.

## Jak to sprawdzono (bez sekretów)

- Odczyt kodu i workflow: `.github/workflows/auto-release.yml`, `db-migrate-production.yml`,
  `backup-restore-drill.yml`, `preview-ai-smoke.yml`, `deploy-screening-worker.yml`,
  `tools/release/auto/*.mjs`, `tools/db-migrate/apply.mjs`,
  `supabase/migrations/20261007000200_sales_leads.sql`.
- Testy offline: `node --test tests/auto-release-*.test.mjs tests/backup-drill.test.mjs` — 103/103
  PASS (Node 22, lokalnie, bez bazy i bez sieci).
- Metadane przebiegów GitHub Actions (status, nazwy kroków, kody wyniku). Wartości sekretów nie były
  czytane ani potrzebne.
- **NOT VERIFIED:** ustawienia środowisk GitHuba (wymagani zatwierdzający, dozwolone gałęzie). API
  środowisk jest niedostępne z sesji agenta (HTTP 403 z proxy). Opis środowisk poniżej pochodzi
  z komentarzy w workflow i z dokumentów, nie z odczytu ustawień. Sprawdzenie: propozycja T5
  (sekcja 9).

## 1. Konflikt zasad produkcyjnych z drogą B — usunięty w tym PR

**Konflikt.** Reguła 1 „Production access rules” w `AGENTS.md` mówiła, że migracje produkcyjne idą
*wyłącznie* przez `db-migrate-production` w `production-approval` i że dane dostępowe do produkcyjnej
bazy istnieją *wyłącznie* jako sekrety tego środowiska. Tymczasem:

- droga B (decyzja właściciela 17.11.2026, `docs/DECYZJE.md`) jest już w kodzie na `main` (PR #499):
  zadanie `migrate` w `auto-release.yml` wgrywa migracje dodające z sekretu
  `AUTO_MIGRATE_DATABASE_URL` w środowisku `auto-migrate`;
- nocna próba odtworzenia kopii (`backup-restore-drill.yml`) używa osobnego sekretu
  `BACKUP_DRILL_DATABASE_URL` w środowisku `backup-drill` (zgoda właściciela 29.11.2026, wpis
  w `docs/DECYZJE.md`).

Agent czytający samą regułę 1 musiałby uznać drogę B za zakazaną, a jej uruchomienie za incydent
z reguły 4.

**Rozstrzygnięcie (tylko zapis istniejących decyzji, bez nowej bramki).** Reguła 1 w `AGENTS.md`
opisuje teraz dwie drogi:

- (a) `db-migrate-production` + zgoda właściciela — jedyna droga dla każdej migracji, która nie jest
  czysto dodająca;
- (b) droga B — tylko migracje, które przechodzą `DESTRUCTIVE_SQL` i listę dozwolonych instrukcji
  `NON_ADDITIVE_SQL`, przy dowodzie kopii nie starszej niż 24 h.

Reguła wymienia też trzy środowiska, w których mogą być dane dostępowe do produkcyjnej bazy:
`production-approval`, `auto-migrate`, `backup-drill`. Dopasowane są też: rola właściciela w
`AGENTS.md`, linia „Always refused automatically” w `AGENTS.md`, pierwsza pozycja listy decyzji
właściciela w `CLAUDE.md` i wiersz #491 w `docs/ROADMAP.md`.

**Promocje `integration → main`.** Droga B obejmuje tylko pojedyncze wydania, które publikator
przygotowuje sam (`release/auto-pr-<N>`). Publikator pomija PR-y, których commit jest już na `main`
(`publisher.mjs`: `merge-base --is-ancestor … origin/main` → pominięcie), więc migracje, które trafiły
na `main` promocją, **zawsze** idą ręcznie przez `db-migrate-production` za zgodą właściciela —
także dodające. Zapisane w regule 1 (b) i w kroku 5 „Production loop”.

Bez zmian: zakaz `supabase db push`, rejestr (ledger) z `statements` i hashem, reguły 2–6.

## 2. Zabezpieczenia migracji — wszystkie zachowane

Sprawdzone w kodzie na `integration` (to samo co `main` dla `tools/release/auto/`):

| Zabezpieczenie | Gdzie | Stan |
|---|---|---|
| Migracje kasujące/przerabiające (`DROP`, `DELETE FROM`, `TRUNCATE`, `ALTER … DROP/TYPE`, `RENAME`, `UPDATE … SET`) nie idą automatem | `policy.mjs` `DESTRUCTIVE_SQL`; drugi raz w `migrate.mjs` | zachowane |
| Tylko lista dozwolonych instrukcji (`create schema/table/index`, `add column`, `enable row level security`, `comment on`, ramka `begin`/`commit`); granty, polityki, funkcje, widoki, inserty → właściciel | `policy.mjs` `NON_ADDITIVE_SQL` (jeden lekser SQL), w publikatorze i w `migrate` | zachowane, **z jednym wyjątkiem** (niżej) |
| Dowód ukończonej kopii Supabase ≤ 24 h | `policy.mjs` `backupGate`, `backups.mjs` (tylko GET) | zachowane; bez tokenu = `BACKUP_EVIDENCE_MISSING` |
| Brak wykonawcy = brak migracji | `executor` sprawdza tylko obecność sekretu → `MIGRATION_EXECUTOR_UNAVAILABLE` | zachowane |
| Po kolei, stop na pierwszym błędzie, nigdy `supabase db push` | `tools/db-migrate/apply.mjs` | zachowane |
| Rejestr: `statements` (nigdy NULL) + sha256 pliku + SHA wydania | `apply.mjs` | zachowane |
| Ponowne wgranie już wgranej migracji odrzucone | `apply.mjs` (nazwa w rejestrze → odmowa) | zachowane |
| `migrate` uruchamia zaufany kod z `main`; commit wydania czytany tylko jako dane | `auto-release.yml` (`ref: main`) | zachowane |
| Scalanie tylko gdy dokładnie ta lista jest zgłoszona jako wgrana dla dokładnie tego SHA | `run.mjs` faza `finish` | zachowane |
| Błąd → zamrożenie wydań + issue `[auto-release-freeze]`, `ROLLBACK_INSUFFICIENT_DATA_CHANGED` gdy dane mogły się zmienić, `MIGRATION_OUTCOME_UNKNOWN` gdy zadanie padło | `publisher.mjs` | zachowane |
| Publikator nie używa `production-approval` | `auto-release.yml` (brak tego środowiska) | zachowane |
| Kod produktu nie wychodzi przed migracjami, których nie ma jeszcze na `main` | `UNRELEASED_MIGRATIONS_PRECEDE` (`publisher.mjs`: porównanie tylko z `origin/main`) | zachowane, **ale tylko względem `main`** (niżej) |

**Wyjątek: `ENABLE_RLS` jest szerszy niż „tylko dodaje”.** Reguła `ENABLE_RLS` w `policy.mjs`
(z PR #499) przepuszcza `alter table <dowolna tabela> enable row level security`, także dla tabeli,
która już istnieje na produkcji. Włączenie RLS na istniejącej tabeli bez polityk odcina do niej
dostęp ról `anon`/`authenticated` — to nie jest „nowa tabela, nowa kolumna” z decyzji 17.11.2026.
Zapisane jako wyjątek w regule 1 (b) w `AGENTS.md`: do czasu poprawki recenzent każdej migracji
z `enable row level security` sprawdza, że dotyczy ona wyłącznie tabeli tworzonej w tej samej
migracji; inaczej migracja nie może iść drogą B (PR wstrzymany, migracja przez drogę A).
Poprawka kodu („`ENABLE_RLS` tylko dla tabel tworzonych w tej samej migracji”) to **propozycja T7**
(sekcja 9), nie zadanie agenta, dopóki właściciel nie wpisze jej do `docs/ROADMAP.md`. Droga B jest
dziś nieaktywna (brak sekretu `auto-migrate`), więc wyjątek nie działa jeszcze na produkcji.

**`UNRELEASED_MIGRATIONS_PRECEDE` widzi tylko `main`.** Brama porównuje migracje wydania z
`origin/main`. Migracje, które weszły na `main` promocją, ale nie zostały jeszcze wgrane drogą A
(czekają na zatwierdzenie właściciela w `production-approval`), są dla niej niewidoczne: kod, który
ich potrzebuje, może wyjść wcześniej. Zabezpieczeniem jest tu krok 3 „Production loop” (recenzent
promocji ocenia, czy kod działa na schemacie sprzed migracji), nie publikator.

**Sprostowanie zapisu w issue #491 (komentarz z 29.11.2026).** Nocna próba odtworzenia kopii
(`backup-drill`) **nie jest** warunkiem (a) drogi B. Brama `backupGate` czyta wyłącznie listę kopii
z Supabase Management API (token `SUPABASE_ACCESS_TOKEN`). Próba odtworzenia to dodatkowe
sprawdzenie, czy kopię da się odtworzyć i czy czekające migracje na niej przechodzą; jej wynik nie
blokuje i nie odblokowuje publikatora. Gdyby właściciel chciał, żeby PASS próby był warunkiem, to
zmiana kodu — propozycja T4 (sekcja 9).

## 3. Procedura rotacji `request_secret_current`

Sekret podpisu formularza kontaktowego (`private.sales_lead_settings.request_secret_current`) został
odsłonięty w dwóch sesjach agentów 11.11.2026 (issue #420). **Rotacja: NIE ZROBIONA. Ten PR jej nie
wykonuje** — opisuje tylko procedurę.

Jak to działa (z migracji `20261007000200_sales_leads.sql` i `app/rozmowa/actions.ts`):

- aplikacja podpisuje zgłoszenie wartością zmiennej `SALES_LEAD_REQUEST_SECRET` (Vercel Production);
  baza przyjmuje podpis kluczem `request_secret_current` **albo** — dopóki nie jest pusty —
  `request_secret_previous`;
- `private.rotate_sales_lead_request_secret(new_secret)`: obecny → poprzedni, nowy (min. 32 bajty)
  → obecny, zapis czasu; przy niewycofanym poprzednim kończy się `sales_lead_secret_rotation_busy`
  i nic nie zmienia;
- `private.retire_sales_lead_previous_secret()`: czyści poprzedni, najwcześniej 60 minut po rotacji
  (wcześniej `sales_lead_secret_history_open`, nic się nie zmienia);
- obie funkcje są niedostępne dla `anon` i `authenticated`; wywołuje je migracja.

Wniosek: **sama rotacja nie wystarcza.** Odsłonięta wartość staje się „poprzednią” i nadal przyjmuje
podpisy, dopóki nie zostanie wycofana. Część #420 jest zamknięta dopiero po wycofaniu.

Zasady procedury:

- **Bez jawnego sekretu w panelu SQL produkcji.** Wartość nie jest wklejana do SQL Editora, czatu,
  issue ani repozytorium.
- **Tylko zatwierdzona ścieżka.** Rotacja i wycofanie to dwie osobne migracje (zmieniają dane, więc
  `NON_ADDITIVE_SQL`: droga B ich nie wypuści), każda przez `db-migrate-production` za zgodą
  właściciela na dokładny SHA i plik (reguła 1 (a)). Rejestr zapisuje tylko treść pliku — samo
  wywołanie funkcji, bez wartości.
- **Wycofanie nie tylko „po 60 minutach”.** Upływ 60 minut to minimum techniczne funkcji, nie
  warunek wystarczający. Wycofanie przygotowuje się dopiero po potwierdzeniu stanu (krok 3).

Kroki:

0. **Sprawdzenie stanu (agent, tylko odczyt, bez wartości).** Supabase MCP `read_only=true`
   (reguła 2); najpierw lista kolumn, potem wyłącznie test obecności (reguła 6, nigdy `select *`):
   `select leads_enabled, request_secret_current is not null as current_set,
   octet_length(request_secret_current) >= 32 as current_ok, request_secret_previous is not null as
   previous_set, request_secret_rotated_at from private.sales_lead_settings;`
   oraz w Vercel Production tylko nazwy/flaga: czy formularz jest włączony
   (`SALES_LEADS_ENABLED=true`). Gdy nie da się tego ustalić, traktować jak włączony.
1. **Wybór wariantu.**
   - Formularz **wyłączony** (zalecany): nowa wartość powstaje w samej bazie w migracji, np.
     `select private.rotate_sales_lead_request_secret(encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex'));`
     w ramce `begin;` … `commit;` wymaganej przez `apply.mjs`. Nikt jej nie zna i niczego nie
     kopiuje.
   - Formularz **włączony**: **wariant niedostępny** do czasu osobnego, zrecenzowanego runbooka
     (propozycja T6). Vercel i baza muszą mieć tę samą wartość, a w oknie przejściowym baza przyjmuje
     podpis zarówno nowym, jak i starym kluczem — przyjęte zgłoszenie nie dowodzi więc, że Vercel
     podpisuje nową wartością, a samo zgłoszenie zapisuje dane i może uruchomić prawdziwą wysyłkę.
     Brak dziś sondy, która bez ujawniania wartości i bez zapisu zgłoszenia odróżnia klucze.
   - **Wyłączenie formularza robi wyłącznie właściciel** (reguła 3 w `AGENTS.md`: agent nie zmienia
     zmiennych Vercel Production). Co kliknąć: https://vercel.com/ → projekt `skillcheck-core` →
     Settings → Environment Variables → zmienna `SALES_LEADS_ENABLED` (środowisko Production) → Edit →
     wartość `false` → Save, potem Deployments → ostatnie wdrożenie Production → Redeploy (zmienna
     działa dopiero po nowym wdrożeniu).
   - **Skutek, który właściciel musi znać przed odpowiedzią:** po rotacji w bazie nikt nie zna nowej
     wartości, a Vercel podpisuje starą, więc formularz kontaktowy **nie może wrócić**, dopóki nie
     będzie kolejnej rotacji ze znaną wartością (propozycja T6 albo inny zrecenzowany runbook). To
     oznacza wyłączenie formularza sprzedażowego **na czas nieokreślony**.
   - Pytanie do właściciela (jedno, TAK/NIE, dopiero z powyższym skutkiem): „Czy wyłączasz formularz
     kontaktowy na czas nieokreślony, żeby wymienić odsłonięty klucz? Polecam TAK — odsłonięty klucz
     nadal przyjmuje podpisy.” Przy NIE rotacja czeka na T6.
   - `previous_set = true` przed startem: poprzednia rotacja niedokończona — najpierw krok 3–4.
2. **Rotacja.** Wykonawca: PR z migracją rotacji (L3, niezależny przegląd); po wydaniu na `main`
   link dla właściciela do zatwierdzenia `db-migrate-production`. Właściciel: jedno zatwierdzenie.
3. **Potwierdzenie przed wycofaniem (agent).** Krok 0 ponownie: oczekiwane `current_ok = true`,
   `previous_set = true`, `request_secret_rotated_at` z dnia rotacji; formularz nadal wyłączony
   (`SALES_LEADS_ENABLED` w Vercel Production różne od `true`). Ani upływ 60 minut, ani przyjęte
   zgłoszenie nie są dowodem wystarczającym do wycofania. Wynik w #420, bez wartości.
4. **Wycofanie.** Dopiero po kroku 3 i najwcześniej 60 minut po rotacji (najprościej następnego
   dnia): osobny PR z migracją `select private.retire_sales_lead_previous_secret();` w samodzielnej
   ramce `begin;` … `commit;` wymaganej przez `apply.mjs` (jak przy rotacji), ta sama ścieżka i jedno zatwierdzenie właściciela. Za wcześnie → `sales_lead_secret_history_open`, nic
   się nie zmienia.
5. **Zamknięcie (agent).** Krok 0: oczekiwane `current_ok = true`, `previous_set = false`.
   Komentarz w #420 i zamknięcie tej części.

Przy okazji (z #420, bez odsłonięcia): `private.cv_bulk_settings.worker_secret` i
`private.sales_mail_settings.worker_secret` — przegląd, nie pilne.

## 4. Rozdzielenie środowisk GitHuba

| Środowisko | Sekrety (tylko nazwy) | Kto używa | Zatwierdzanie | Stan 05.12.2026 |
|---|---|---|---|---|
| `production-approval` | `PRODUCTION_DATABASE_URL`, `PRODUCTION_DATABASE_CA_CERT` (brak — ostrzeżenie w przebiegu), `SUPABASE_ACCESS_TOKEN` | `db-migrate-production.yml`, `deploy-screening-worker.yml` (oba tylko ręczny start) | właściciel zatwierdza każdy przebieg | działa (rotacja hasła potwierdzona przebiegiem 43919976736) |
| `auto-migrate` | `AUTO_MIGRATE_DATABASE_URL`, opcjonalnie `AUTO_MIGRATE_DATABASE_CA_CERT` | `auto-release.yml`: `executor` (tylko obecność), `migrate` | bez zatwierdzania, tylko gałąź `main` (wg workflow) | **brak sekretu** → droga B nieaktywna |
| `agent-control` | `AGENT_PIPELINE_APP_ID`, `…_INSTALLATION_ID`, `…_PRIVATE_KEY`; planowany `SUPABASE_ACCESS_TOKEN` | `auto-release.yml`: `publish`, `finish` | bez zatwierdzania | publikator działa (przebiegi 03–04.12: success); **brak tokenu Supabase** |
| `backup-drill` | `BACKUP_DRILL_DATABASE_URL` | `backup-restore-drill.yml` (co noc 02:41 UTC) | bez zatwierdzania, gałąź `main` | **brak sekretu**: każdy przebieg od 25.11 kończy się `BLOCKED_MISSING_SECRET` (ostatni: 47260235778, 04.12) |

Co daje rozdział:

- zadanie `migrate` ma tylko adres bazy — nie ma klucza aplikacji GitHub; zadania `publish`/`finish`
  mają klucz aplikacji i token Supabase, ale nie mają adresu bazy; próba odtworzenia nie ma ani
  jednego, ani drugiego;
- żadne środowisko bez zatwierdzania nie ma w nazwie „production” — celowo: publikator potwierdza
  wdrożenie Vercel po środowisku GitHuba pasującym do `/production/i`, a każde zadanie ze
  środowiskiem zapisuje własne wdrożenie (komentarz w `auto-release.yml`);
- `production-approval` pozostaje wyłącznie ścieżką ręczną z zatwierdzeniem właściciela; publikator
  go nie używa.

Ryzyko do decyzji (nie błąd w kodzie): jeśli `AUTO_MIGRATE_DATABASE_URL` i
`BACKUP_DRILL_DATABASE_URL` zostaną ustawione na tę samą rolę `postgres` co `PRODUCTION_DATABASE_URL`,
to:

- próba odtworzenia dostaje dane dostępowe z prawem zapisu (tryb tylko do odczytu wymusza sama próba
  w swojej sesji, nie baza);
- przy następnej zmianie hasła trzeba w tej samej sesji zaktualizować **trzy** sekrety; pominięcie
  `auto-migrate` zatrzyma drogę B przy pierwszej migracji (`MIGRATION_FAILED`, zamrożenie wydań),
  pominięcie `backup-drill` — nocną próbę.

Zalecenie: osobna rola tylko do odczytu dla próby (propozycja T3). Dla `auto-migrate` osobna rola jest
trudniejsza (migracje muszą być właścicielem tworzonych obiektów) — do czasu decyzji procedura
rotacji hasła (sekcja 8) obejmuje wszystkie sekrety z tym samym hasłem.

## 5. `SUPABASE_ACCESS_TOKEN` w `agent-control` — co zacznie działać samo

Droga B potrzebuje **dwóch** rzeczy: `AUTO_MIGRATE_DATABASE_URL` (wykonawca) i
`SUPABASE_ACCESS_TOKEN` w `agent-control` (dowód kopii). Bez tokenu każda migracja dostaje
`BACKUP_EVIDENCE_MISSING`. Ten sam token jest jednak w tym samym zadaniu używany przez krok
wdrożenia `screening-worker` (#461, etap 1). Po jego wpisaniu automatycznie, bez dalszego kroku
człowieka:

1. **Odczyt listy kopii** (`backups.mjs`, jeden GET) — tylko gdy jest też wykonawca migracji.
   Zamierzone.
2. **Wdrożenie produkcyjnej Edge Function `screening-worker`** z commita na `main`
   (`worker-deploy.mjs`), gdy commit wydania dotyka modułów workera. W normalnym przebiegu do tego
   nie dochodzi, bo brama `WORKER_DEPLOY_REQUIRED` odrzuca takie wydanie przed scaleniem. Ale krok
   wdrożenia uruchomi się:
   - gdy po scaleniu nie da się ustalić zakresu (`WORKER_SCOPE_UNKNOWN` liczy się jako „potrzebne”);
     dziś kończy się to wycofaniem wydania i zamrożeniem (`WORKER_DEPLOY_UNAVAILABLE`), z tokenem —
     wdrożeniem workera na produkcję;
   - przy wznowionym wycofaniu (`recovered`), gdy różnica dotyka workera.

   `AGENTS.md` wymienia „production Edge Function deploy” wśród działań wymagających zgody
   właściciela, a #461 przewiduje automatyczne wdrożenie dopiero w etapie 2, po osobnym przeglądzie.
   Wpisanie tokenu dla drogi B **włączyłoby więc częściowo etap 1 #461 bez tej decyzji**.
3. **Zakres tokenu.** Token dostępu konta Supabase działa na całe konto (wszystkie projekty
   i operacje Management API), nie tylko na odczyt kopii jednego projektu. Dostaje go cały proces
   publikatora (`run.mjs`), a przez to każdy kod w `tools/release/auto/` na `main`. Zmiany tego
   katalogu są odrzucane przez publikator (`SECRETS_OR_PIPELINE`), ale mogą wejść na `main` promocją
   scaloną przez sesję recenzenta.

Wniosek: **T1 jest warunkiem przed dodaniem `SUPABASE_ACCESS_TOKEN` do `agent-control`.** T1
rozdziela użycia tokenu tak, żeby odczyt dowodu kopii działał bez możliwości wdrożenia workera.
Test T1 (offline, bez produkcji, atrapy `gh`/`git`/`spawn` jak w `tests/auto-release-*.test.mjs`):
z tokenem obecnym i wdrożeniem workera wyłączonym — `backupGate` dostaje listę kopii, a krok
wdrożenia nie wywołuje CLI w żadnej ścieżce: zwykłe wydanie, `WORKER_SCOPE_UNKNOWN` po scaleniu
(post-merge) i wznowione wycofanie (recovery); w tych dwóch ostatnich wynik to wycofanie +
zamrożenie, jak dziś bez tokenu. Do tego czasu droga B zostaje nieaktywna. Nie dotyczy to
`backup-drill` — ten sekret można wpisać niezależnie.

## 6. OpenAI na Preview — izolacja i koszty

Stan (NOT VERIFIED dziś dla zmiennych Vercel i sekretów funkcji — agent nie czyta wartości):

- **Kto czyta klucz (z kodu).** Analiza CV: funkcja `screening-worker` czyta `OPENAI_API_KEY`
  z sekretów funkcji Supabase (`supabase/functions/screening-worker/index.ts`), nie z Vercela.
  Zadania z AI (R1 krok 3a): `exercise-generation-action.ts` czyta `OPENAI_API_KEY` z Vercela.
  Test dymny: `preview-ai-smoke.yml` w środowisku GitHuba `preview-db`.
- **Vercel Preview**: 26.11.2026 brak klucza (`docs/checks/r1-preview-walk-2026-11-26b.md`:
  „Konfiguracja modelu jest niedostępna”). Wpisanie go to nowy koszt i decyzja właściciela
  (`docs/ROADMAP.md`, „Czeka na właściciela”).
- **Baza**: skrypt testu dymnego odmawia adresu innego niż `orbyscrupgnupifzlqxp`; zgoda na zapis
  na Preview pochodzi z zaufanej polityki z `integration` (`scripts/preview-freeze-guard.mjs`).

Kontrole kosztów — trzy osobne, żadnej nie deklarujemy jako potwierdzonej:

1. **Rejestr kosztów i budżety w aplikacji** (SC-021-B/C: wpis w `ai_ledger`, 80% ostrzeżenie,
   100% blokada). Działają **tylko przy `AI_GATEWAY_ENABLED=true`**, osobno w Vercel Preview
   (zadania z AI) i w sekretach funkcji `screening-worker` na `skillcheck-preview` (analiza CV);
   bez tej flagi analiza CV omija bramkę, rejestr i budżety (`index.ts`: wyłączona = bezpośrednie
   wywołanie). Warunek przed każdym pomiarem kosztu (R9): potwierdzić, że każda analiza CV
   z przebiegu ma wpis w rejestrze. Do tego limit 20 prób generowania zadań na rekrutację.
2. **Osobny projekt i klucz OpenAI dla Preview** (zalecenie dla właściciela): projekt
   „skillcheck-preview” z własnym kluczem, klucz produkcyjny nigdy w Preview. Daje rozdzielenie
   zużycia i porównanie z rejestrem; dziś nie wiadomo, czy klucz w `preview-db` jest osobny.
3. **Limit w projekcie OpenAI.** Ustawienie limitu w projekcie może działać jako powiadomienie
   (alert), a nie twarda blokada — nie nazywamy go twardym limitem, dopóki pierwszy przebieg nie
   pokaże, jak działa ([dokumentacja OpenAI o projektach](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform)).
   Ewentualne twarde egzekwowanie limitu to osobna kontrola (budżety z pkt 1).

Luka (do zadania, nie do tego PR): zadanie `smoke` w `preview-ai-smoke.yml` uruchamia kod z gałęzi,
która wywołała przebieg (`ref: ${{ github.sha }}`), z kluczem OpenAI w zmiennych; limit „najwyżej
10 analiz” i strażnik bazy są w tym samym kodzie gałęzi, więc nie są twardą granicą. Propozycja T2.

## 7. Co robią agenci, a co naprawdę wymaga właściciela

**Agenci (bez pytania):**

- ta dokumentacja; zadanie T1 w ramach #491 (kod, testy, PR, przegląd, scalenie do `integration`,
  promocja wg „Production loop”);
- propozycje T2–T7 **nie** są robione bez pytania: czekają, aż właściciel wpisze je do
  `docs/ROADMAP.md` (kolejność i zakres zmienia tylko właściciel);
- po wpisaniu sekretów przez właściciela: sprawdzenie najbliższych przebiegów (próba odtworzenia,
  publikator) w logach, sprawdzenia stanu przy rotacji (sekcja 3, kroki 0, 3 i 5), zapis wyników w #420/#491;
- przygotowanie list migracji i linków do zatwierdzenia w `production-approval`.

**Właściciel (sekrety, nowe dane dostępowe, koszty — reguły 3, 5, 6 i lista w `CLAUDE.md`):**

| # | Czynność | Kiedy | Blokuje |
|---|---|---|---|
| O1 | Sekret `BACKUP_DRILL_DATABASE_URL` w środowisku `backup-drill` (zgoda 29.11.2026 już jest); środowisko ograniczone do gałęzi `main` **przed** wpisaniem sekretu | od razu; lepiej po T3 (rola tylko do odczytu), jeśli właściciel wpisze ją do ROADMAP | nocną próbę odtworzenia |
| O2 | Rotacja `request_secret_current` (sekcja 3): gdy formularz jest włączony — decyzja TAK/NIE o jego wyłączeniu; skutek: formularz wyłączony **na czas nieokreślony**, do rotacji ze znaną wartością (T6 lub inny zrecenzowany runbook). Przy TAK właściciel sam zmienia `SALES_LEADS_ENABLED` na `false` w Vercel Production (https://vercel.com/ → `skillcheck-core` → Settings → Environment Variables → Edit → Save, potem Redeploy) — agent tego nie robi (reguła 3). Upływ 60 minut ani udane zgłoszenie nie wystarczają do wycofania starego klucza. Potem dwa zatwierdzenia `db-migrate-production` (rotacja, osobno wycofanie) | po kroku 0 agenta | zamknięcie #420 |
| O3 | Sekret `AUTO_MIGRATE_DATABASE_URL` w środowisku `auto-migrate`; środowisko ograniczone do gałęzi `main` **przed** wpisaniem sekretu (inaczej dostałby go job z innej gałęzi, który wskaże to środowisko) | po decyzji o roli (sekcja 4) | drogę B |
| O4 | `SUPABASE_ACCESS_TOKEN` w `agent-control` | **dopiero po T1** (sekcja 5) | drogę B (dowód kopii) |
| O5 | Opcjonalnie `PRODUCTION_DATABASE_CA_CERT` w `production-approval` (Supabase → Database → SSL Configuration → Download certificate) | dowolnie | nic (wzmocnienie) |
| O6 | Decyzja o kluczu OpenAI dla Preview (sekcja 6) | dowolnie | R0 SC-005, R1 krok 3a, R9 |

Każda z tych czynności to jednorazowe wpisanie wartości, której agent nie może znać. Dalej wszystko
działa samo: próba co noc, publikator co kilka godzin. Linki do ustawień środowisk:
https://github.com/krzysztofsyska/skillcheck-core/settings/environments.

## 8. Rotacja hasła produkcyjnej bazy — potwierdzona

- 16.11.2026 właściciel zmienił hasło bazy w Supabase i zaktualizował `PRODUCTION_DATABASE_URL`
  w `production-approval` (Session pooler, `sslmode=require`); komentarz w #420 z 16.11.2026.
- Potwierdzenie: przebieg `db-migrate-production` w trybie `inspect` (tylko odczyt)
  [43919976736](https://github.com/krzysztofsyska/skillcheck-core/actions/runs/43919976736), SHA
  `896cac45b0e34ad0192b80054c1e1c2547bc91b2`, 16.11.2026 17:35 UTC — **success** (sprawdzone
  05.12.2026 przez API). Połączenie z nowym sekretem działa, nic nie zostało zmienione.
- Zdanie „Still open: rotation of the database password” nie występuje już w `CLAUDE.md` (sprawdzone
  05.12.2026).
- W #420 otwarta zostaje tylko rotacja `request_secret_current` (sekcja 3) i opcjonalny certyfikat
  CA (O5).

Na przyszłość: hasło roli `postgres` może siedzieć w kilku sekretach (sekcja 4). Przy następnej
rotacji, w tej samej sesji: `production-approval` → `PRODUCTION_DATABASE_URL` oraz każdy z
`AUTO_MIGRATE_DATABASE_URL` / `BACKUP_DRILL_DATABASE_URL`, który używa tej roli. Sprawdzenie:
`db-migrate-production` w trybie `inspect` oraz najbliższy nocny przebieg próby.

## 9. Osobne zadania i propozycje (zmiana kodu lub workflow — poza tym PR)

**Zadanie w ramach istniejącej pozycji `docs/ROADMAP.md`** (#491, „Utrzymanie wydań”):

| # | Zadanie | Poziom | Dlaczego |
|---|---|---|---|
| T1 | Rozdzielić użycia `SUPABASE_ACCESS_TOKEN` w publikatorze: krok wdrożenia `screening-worker` za jawnym przełącznikiem (domyślnie wyłączony do etapu 2 #461) albo osobny sekret/środowisko dla wdrożenia; odczyt kopii przekazywać tylko do `readBackups`. Test offline bez produkcji: odczyt dowodu kopii działa bez możliwości wdrożenia workera — w zwykłym wydaniu, po scaleniu (`WORKER_SCOPE_UNKNOWN`) i przy wznowionym wycofaniu (sekcja 5). Warunek przed O4. | L3, OPERATIONS (`tools/release/auto/`, `auto-release.yml`) | sekcja 5 |

**Propozycje — nie są zadaniami agentów**, dopóki właściciel nie wpisze ich do `docs/ROADMAP.md`
(zakres i kolejność zmienia tylko właściciel). Agent ich nie zaczyna i nie proponuje jako pracy
„bez pytania”.

| # | Propozycja | Poziom | Dlaczego |
|---|---|---|---|
| T2 | `preview-ai-smoke.yml`: uruchamiać skrypt smoke z zaufanego `integration` (jak `preflight`), limit 10 analiz i strażnik bazy w zaufanym kodzie. | L3, OPERATIONS | sekcja 6 |
| T3 | Rola bazy tylko do odczytu dla próby odtworzenia (migracja z grantami — `NON_ADDITIVE_SQL`, więc przez `db-migrate-production` za zgodą właściciela) + aktualizacja opisu O1. | L3, BACKEND | sekcja 4 |
| T4 | (Tylko na życzenie właściciela) PASS nocnej próby jako dodatkowy warunek drogi B. | L3, OPERATIONS | sekcja 2 |
| T5 | Sprawdzić ustawienia środowisk (`production-approval`: zatwierdzający; `auto-migrate`, `backup-drill`: tylko `main`) — odczyt sesją z dostępem do ustawień repozytorium; wynik w #491. | L1, OPERATIONS | sekcja „Jak to sprawdzono” |
| T6 | (Tylko jeśli właściciel chce rotacji przy włączonym formularzu albo jego ponownego włączenia) Sonda zgodności klucza: funkcja w bazie, która dla podpisu kontrolnego zwraca wyłącznie, czy pasuje do `request_secret_current` (bez wartości, bez zapisu zgłoszenia i bez wysyłki), plus osobny, zrecenzowany runbook wymiany ze znaną wartością. | L3, BACKEND (migracja z funkcją — droga A) | sekcja 3 |
| T7 | `policy.mjs` `ENABLE_RLS`: dopuszczać `enable row level security` tylko dla tabel tworzonych w tej samej migracji (inne → `NON_ADDITIVE_SQL`), z testem offline. Do tego czasu obowiązuje wyjątek z reguły 1 (b). | L3, OPERATIONS (`tools/release/auto/`) | sekcja 2 |

## 10. Bezpieczeństwo publikacji tego PR

- Gałąź zadania `claude/…` z PR do `integration` uruchamia tylko workflow `pull_request` bez
  środowisk i sekretów (`checks.yml`, `agent-gates.yml`, testy zależne od ścieżek) oraz Preview
  Vercel. Workflow ze środowiskami (`auto-release`, `backup-restore-drill`, `cv-bulk-pump`,
  `sc19-daily-digest`, `db-migrate-production`, `deploy-screening-worker`, `preview-db-migrate`,
  `preview-ai-smoke`) startują z harmonogramu, ręcznie albo po pushu na `main`/`integration`/
  `preview-*/**` — nie z tego PR.
- Po scaleniu do `integration` (przez recenzenta): push na `integration` uruchamia `Checks` i
  `Preview DB migrate` (tylko baza Preview, brak nowych migracji), a publikator może wydać ten PR na
  `main` jak każdą inną zmianę samej dokumentacji: bez migracji, bez workera, bez sekretów.
