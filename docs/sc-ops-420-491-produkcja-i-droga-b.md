# SC-OPS #420 / #491 — dostęp do produkcyjnej bazy, droga B i sekrety (stan na 05.12.2026)

Zadanie: „Utrzymanie wydań” w `docs/ROADMAP.md`, issue
[#420](https://github.com/krzysztofsyska/skillcheck-core/issues/420) i
[#491](https://github.com/krzysztofsyska/skillcheck-core/issues/491). Zakres: **tylko
dokumentacja**. Ten dokument nie zmienia kodu, workflow, ustawień, sekretów ani bazy. Rzeczy, które
wymagają zmiany kodu lub workflow, są opisane jako osobne zadania T1–T5 (sekcja 9).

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
  z komentarzy w workflow i z dokumentów, nie z odczytu ustawień. Sprawdzenie: zadanie T5.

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

Bez zmian: zakaz `supabase db push`, rejestr (ledger) z `statements` i hashem, reguły 2–6, krok 5
„Production loop” (promocja `integration → main` nie wgrywa migracji sama — robi to dalej
`db-migrate-production` albo, dla migracji dodających, publikator).

## 2. Zabezpieczenia migracji — wszystkie zachowane

Sprawdzone w kodzie na `integration` (to samo co `main` dla `tools/release/auto/`):

| Zabezpieczenie | Gdzie | Stan |
|---|---|---|
| Migracje kasujące/przerabiające (`DROP`, `DELETE FROM`, `TRUNCATE`, `ALTER … DROP/TYPE`, `RENAME`, `UPDATE … SET`) nie idą automatem | `policy.mjs` `DESTRUCTIVE_SQL`; drugi raz w `migrate.mjs` | zachowane |
| Tylko lista dozwolonych instrukcji (`create schema/table/index`, `add column`, `enable row level security`, `comment on`, ramka `begin`/`commit`); granty, polityki, funkcje, widoki, inserty → właściciel | `policy.mjs` `NON_ADDITIVE_SQL` (jeden lekser SQL), w publikatorze i w `migrate` | zachowane |
| Dowód ukończonej kopii Supabase ≤ 24 h | `policy.mjs` `backupGate`, `backups.mjs` (tylko GET) | zachowane; bez tokenu = `BACKUP_EVIDENCE_MISSING` |
| Brak wykonawcy = brak migracji | `executor` sprawdza tylko obecność sekretu → `MIGRATION_EXECUTOR_UNAVAILABLE` | zachowane |
| Po kolei, stop na pierwszym błędzie, nigdy `supabase db push` | `tools/db-migrate/apply.mjs` | zachowane |
| Rejestr: `statements` (nigdy NULL) + sha256 pliku + SHA wydania | `apply.mjs` | zachowane |
| Ponowne wgranie już wgranej migracji odrzucone | `apply.mjs` (nazwa w rejestrze → odmowa) | zachowane |
| `migrate` uruchamia zaufany kod z `main`; commit wydania czytany tylko jako dane | `auto-release.yml` (`ref: main`) | zachowane |
| Scalanie tylko gdy dokładnie ta lista jest zgłoszona jako wgrana dla dokładnie tego SHA | `run.mjs` faza `finish` | zachowane |
| Błąd → zamrożenie wydań + issue `[auto-release-freeze]`, `ROLLBACK_INSUFFICIENT_DATA_CHANGED` gdy dane mogły się zmienić, `MIGRATION_OUTCOME_UNKNOWN` gdy zadanie padło | `publisher.mjs` | zachowane |
| Publikator nie używa `production-approval` | `auto-release.yml` (brak tego środowiska) | zachowane |
| Kod produktu nie wychodzi przed swoimi migracjami | `UNRELEASED_MIGRATIONS_PRECEDE` | zachowane |

**Sprostowanie zapisu w issue #491 (komentarz z 29.11.2026).** Nocna próba odtworzenia kopii
(`backup-drill`) **nie jest** warunkiem (a) drogi B. Brama `backupGate` czyta wyłącznie listę kopii
z Supabase Management API (token `SUPABASE_ACCESS_TOKEN`). Próba odtworzenia to dodatkowe
sprawdzenie, czy kopię da się odtworzyć i czy czekające migracje na niej przechodzą; jej wynik nie
blokuje i nie odblokowuje publikatora. Gdyby właściciel chciał, żeby PASS próby był warunkiem, to
zmiana kodu — zadanie T4.

## 3. Procedura rotacji `request_secret_current`

Sekret podpisu formularza kontaktowego (`private.sales_lead_settings.request_secret_current`) został
odsłonięty w dwóch sesjach agentów 11.11.2026 (issue #420). **Rotacja: NIE ZROBIONA.**

Jak to działa (z migracji `20261007000200_sales_leads.sql` i `app/rozmowa/actions.ts`):

- aplikacja podpisuje zgłoszenie wartością zmiennej `SALES_LEAD_REQUEST_SECRET` (Vercel Production);
  baza sprawdza podpis kluczem `request_secret_current` **albo** `request_secret_previous`;
- `private.rotate_sales_lead_request_secret(new_secret)` przenosi obecny klucz do „poprzedniego”,
  wstawia nowy (min. 32 bajty) i zapisuje czas; drugiej rotacji nie da się zacząć, dopóki poprzedni
  klucz nie zostanie wycofany (`sales_lead_secret_rotation_busy`);
- `private.retire_sales_lead_previous_secret()` usuwa poprzedni klucz, najwcześniej 60 minut po
  rotacji (wcześniej `sales_lead_secret_history_open`).

Dzięki temu zmiana jest bez przerwy w działaniu formularza: przez co najmniej 60 minut ważne są oba
klucze.

Kolejność (krok 1–4 wykonuje właściciel, bo dotyczy sekretu produkcyjnego i zmiennej Vercel
Production — reguły 3 i 6 `AGENTS.md`; agent nie zna i nie potrzebuje wartości):

1. Wygenerować nową losową wartość, co najmniej 32 znaki (np. generator haseł w menedżerze haseł,
   64 znaki szesnastkowe). Nie wklejać jej do czatu ani do issue.
2. Supabase → projekt `wsvjawuikxfzjyivxgsu` → SQL Editor
   (https://supabase.com/dashboard/project/wsvjawuikxfzjyivxgsu/sql/new): uruchomić
   `select private.rotate_sales_lead_request_secret('<nowa wartość>');`
3. W ciągu 60 minut: Vercel → projekt `skillcheck-core` → Settings → Environment Variables →
   `SALES_LEAD_REQUEST_SECRET` (Production) → Edit → nowa wartość → Save; potem Deployments →
   ostatnie wdrożenie produkcyjne → „Redeploy” (zmienna działa dopiero w nowym wdrożeniu).
4. Po co najmniej 60 minutach w tym samym SQL Editor:
   `select private.retire_sales_lead_previous_secret();`
5. Sprawdzenie (agent, tylko odczyt, Supabase MCP `read_only=true`, test obecności — reguła 6):
   `select request_secret_previous is null as retired, request_secret_rotated_at from private.sales_lead_settings;`
   oczekiwane: `retired = true` i data rotacji z dnia wykonania. Agent zapisuje wynik w #420
   (czas, wykonawca: właściciel, zakres) — to spełnia wymóg zapisu z reguły 4.

Uwagi:

- Jeśli formularz jest wyłączony (`SALES_LEADS_ENABLED` ≠ `true`), kroki są te same, a okno 60 minut
  nie ma znaczenia dla klientów.
- Kroku 2 nie da się zrobić migracją: wartość sekretu trafiłaby do repozytorium.
- Przy okazji (z #420, bez odsłonięcia): `private.cv_bulk_settings.worker_secret` i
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

Zalecenie: osobna rola tylko do odczytu dla próby (zadanie T3). Dla `auto-migrate` osobna rola jest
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

Wniosek: **nie wpisywać `SUPABASE_ACCESS_TOKEN` do `agent-control`, zanim nie zostanie zrobione
zadanie T1** (rozdzielenie: token do odczytu kopii nie włącza wdrożenia workera). Do tego czasu
droga B zostaje nieaktywna. Nie dotyczy to `backup-drill` — ten sekret można wpisać niezależnie.

## 6. OpenAI na Preview — izolacja i koszty

Stan:

- **Vercel Preview**: brak `OPENAI_API_KEY` (przejście R1 26.11.2026,
  `docs/checks/r1-preview-walk-2026-11-26b.md`: „Konfiguracja modelu jest niedostępna”). Wpisanie go
  to nowy koszt i decyzja właściciela (`docs/ROADMAP.md`, „Czeka na właściciela”). NOT VERIFIED dziś
  (zmiennych Vercel agent nie odczytuje).
- **GitHub, środowisko `preview-db`**: `OPENAI_API_KEY` + `PREVIEW_DATABASE_URL`, używane przez
  `preview-ai-smoke.yml` (start: push na gałąź `preview-ai/**`).
- Baza: skrypt odmawia adresu, który nie jest `orbyscrupgnupifzlqxp` albo zawiera
  `wsvjawuikxfzjyivxgsu`. Zgoda na zapis na Preview pochodzi z zaufanej polityki z `integration`
  (`scripts/preview-freeze-guard.mjs`).
- Koszty w aplikacji: budżety AI SC-021-C (80% ostrzeżenie, 100% blokada, `ai_ledger` w bazie danego
  środowiska) i limit 20 prób generowania zadań na rekrutację. Na Preview działają na bazie Preview,
  osobno od produkcji.

Luki (do zadań, nie do tego PR):

- zadanie `smoke` uruchamia kod z **gałęzi, która wywołała przebieg** (`ref: ${{ github.sha }}`),
  z kluczem OpenAI w zmiennych. Limit „najwyżej 10 analiz” i strażnik bazy są w tym samym kodzie
  gałęzi, więc nie są twardą granicą. Zadanie T2;
- nie wiadomo, czy klucz w `preview-db` jest osobnym kluczem (osobny projekt OpenAI z własnym limitem
  miesięcznym), czy tym samym co produkcyjny. Jedyną twardą granicą kosztu poza aplikacją jest limit
  w panelu OpenAI. Zalecenie dla właściciela: osobny projekt OpenAI „SkillCheck Preview” z niskim
  twardym limitem i osobny klucz dla Preview (Vercel Preview i `preview-db`); klucz produkcyjny nigdy
  w środowiskach Preview.

## 7. Co robią agenci, a co naprawdę wymaga właściciela

**Agenci (bez pytania):**

- ta dokumentacja; zadania T1–T5 (kod, testy, PR, przegląd, scalenie do `integration`, promocja wg
  „Production loop”);
- po wpisaniu sekretów przez właściciela: sprawdzenie najbliższych przebiegów (próba odtworzenia,
  publikator) w logach, test obecności po rotacji (sekcja 3, krok 5), zapis wyników w #420/#491;
- przygotowanie list migracji i linków do zatwierdzenia w `production-approval`.

**Właściciel (sekrety, nowe dane dostępowe, koszty — reguły 3, 5, 6 i lista w `CLAUDE.md`):**

| # | Czynność | Kiedy | Blokuje |
|---|---|---|---|
| O1 | Sekret `BACKUP_DRILL_DATABASE_URL` w środowisku `backup-drill` (zgoda 29.11.2026 już jest) | od razu; lepiej po T3 (rola tylko do odczytu) | nocną próbę odtworzenia |
| O2 | Rotacja `request_secret_current` (sekcja 3) | od razu | zamknięcie #420 |
| O3 | Sekret `AUTO_MIGRATE_DATABASE_URL` w środowisku `auto-migrate` | po decyzji o roli (sekcja 4) | drogę B |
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

## 9. Osobne zadania (zmiana kodu lub workflow — poza tym PR)

| # | Zadanie | Poziom | Dlaczego |
|---|---|---|---|
| T1 | Rozdzielić użycia `SUPABASE_ACCESS_TOKEN` w publikatorze: krok wdrożenia `screening-worker` za jawnym przełącznikiem (domyślnie wyłączony do etapu 2 #461) albo osobny sekret/środowisko dla wdrożenia; odczyt kopii przekazywać tylko do `readBackups`. Testy: z tokenem i bez przełącznika `WORKER_SCOPE_UNKNOWN` daje wycofanie + zamrożenie, nie wdrożenie. | L3, OPERATIONS (`tools/release/auto/`, `auto-release.yml`) | sekcja 5 |
| T2 | `preview-ai-smoke.yml`: uruchamiać skrypt smoke z zaufanego `integration` (jak `preflight`), limit 10 analiz i strażnik bazy w zaufanym kodzie. | L3, OPERATIONS | sekcja 6 |
| T3 | Rola bazy tylko do odczytu dla próby odtworzenia (migracja z grantami — `NON_ADDITIVE_SQL`, więc przez `db-migrate-production` za zgodą właściciela) + aktualizacja opisu O1. | L3, BACKEND | sekcja 4 |
| T4 | (Tylko na życzenie właściciela) PASS nocnej próby jako dodatkowy warunek drogi B. | L3, OPERATIONS | sekcja 2 |
| T5 | Sprawdzić ustawienia środowisk (`production-approval`: zatwierdzający; `auto-migrate`, `backup-drill`: tylko `main`) — odczyt sesją z dostępem do ustawień repozytorium; wynik w #491. | L1, OPERATIONS | sekcja „Jak to sprawdzono” |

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
