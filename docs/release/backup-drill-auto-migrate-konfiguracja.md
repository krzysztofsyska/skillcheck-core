# Próba odtworzenia kopii (backup-drill) i automatyczne migracje (auto-migrate) — konfiguracja

TASK: SC-OPS — instrukcja dla #491 (droga B) z zależnością #461 · LEVEL: L3 (dokumentacja) ·
SCOPE: OPERATIONS · stan na 05.12.2026

Ten plik niczego nie zmienia. Opisuje, co właściciel ustawia raz, w jakiej kolejności, jak
rozdzielone są uprawnienia i jak agent sprawdza wynik bez proszenia właściciela.

Podstawa: droga B — decyzja właściciela z 17.11.2026 (`docs/DECYZJE.md`, `AGENTS.md` zasada
dostępu 1). Zgoda na nocną próbę kopiowania bazy z CV na maszynę GitHuba — odpowiedź właściciela
z 29.11.2026 zapisana w komentarzu w #491. Szczegóły techniczne i kody:
`docs/continuous-release-policy.md`.

## Stan dziś (sprawdzone 05.12.2026, tylko odczyt)

| Element | Stan | Dowód |
|---|---|---|
| Nocna próba odtworzenia kopii | każdy przebieg od 25.11.2026 kończy się `BLOCKED_MISSING_SECRET:BACKUP_DRILL_DATABASE_URL` | ostatni: przebieg 47260235778 (04.12.2026) |
| Wykonawca migracji drogi B | brak sekretu: `AUTO_MIGRATE_EXECUTOR=false`, publikator działa jak dotąd (`MIGRATION_EXECUTOR_UNAVAILABLE` przy wydaniu z migracjami) | przebieg `auto-release` 47411736202 (04.12.2026), job `executor` |
| Dowód świeżej kopii (Supabase) i wdrożenie workera (#461) | `SUPABASE_ACCESS_TOKEN` w środowisku `agent-control` jest pusty | ten sam przebieg, job `publish` |
| Ograniczenie środowisk do gałęzi `main` | **nie da się sprawdzić z sesji agenta** (odczyt ustawień środowisk jest zablokowany, HTTP 403) | — |
| Migracje czekające na produkcję | brak: 29.11.2026 `db-migrate-production` nr 20 wgrał 5 ostatnich; w repozytorium jest 117 plików migracji | przebiegi nr 19 i nr 20 |

Uwaga do komentarza w #491 z 29.11.2026: wynik nocnej próby **nie jest** warunkiem (a) drogi B.
Warunek (a) to lista kopii z Supabase (token `SUPABASE_ACCESS_TOKEN`), czytana przez publikator.
Próba odtworzenia to osobne, dodatkowe sprawdzenie, że z kopii da się odtworzyć bazę.

## Rozdzielenie uprawnień

| Sekret | Środowisko GitHub | Kto go dostaje | Do czego | Co go ogranicza |
|---|---|---|---|---|
| `PRODUCTION_DATABASE_URL` (istnieje) | `production-approval` | tylko `db-migrate-production`, po kliknięciu właściciela | droga A: każda migracja, której droga B nie wypuszcza | zatwierdzenie właściciela na dokładny SHA i listę migracji |
| `AUTO_MIGRATE_DATABASE_URL` (+ opcjonalnie `AUTO_MIGRATE_DATABASE_CA_CERT`) | `auto-migrate` | tylko job `migrate` w `auto-release.yml`, kod z `main` | droga B: tylko migracje dodające | gałąź `main`; bramki `NON_ADDITIVE_SQL` i `DESTRUCTIVE_SQL` sprawdzane w publikatorze i drugi raz w jobie `migrate`; dowód kopii ≤ 24 h; job `publish` widzi tylko „jest / nie ma” (`ready=true/false`), nigdy wartości |
| `BACKUP_DRILL_DATABASE_URL` | `backup-drill` | tylko `backup-restore-drill.yml` | nocna próba odtworzenia, tylko odczyt | gałąź `main`; próba sama wymusza tryb tylko do odczytu (`default_transaction_read_only=on`, zatrzymanie `SOURCE_NOT_READ_ONLY`); kopia nie opuszcza maszyny i jest kasowana; tabele z sekretami i sesje logowania są pomijane |
| `SUPABASE_ACCESS_TOKEN` | `agent-control` | joby `publish` i `finish` w `auto-release.yml`, kod z `main` | (1) odczyt listy kopii (tylko GET) — dowód dla drogi B; (2) #461: wdrożenie `screening-worker` razem z wydaniem | gałąź `main`; do etapu 2 #461 bramka `WORKER_DEPLOY_REQUIRED` zatrzymuje każde wydanie dotykające workera, więc publikator nie wdraża workera sam |

Czego to rozdzielenie **nie** daje (uczciwie):

- W najprostszym ustawieniu trzy adresy bazy (`production-approval`, `auto-migrate`,
  `backup-drill`) używają tego samego użytkownika bazy `postgres` i tego samego hasła. Rozdzielenie
  jest po stronie GitHuba (osobne środowiska, tylko `main`, osobne joby) i w kodzie (bramki), nie
  w bazie. Skutek: przy każdej przyszłej zmianie hasła bazy trzeba w tym samym posiedzeniu
  podmienić **wszystkie trzy** sekrety (patrz #420: zmiana tylko jednego psuje pozostałe drogi).
- Migracje drogi B muszą działać jako właściciel obiektów (`postgres`), tak jak droga A — inny
  użytkownik zostawiłby tabele i funkcje z innym właścicielem.
- Dla próby odtworzenia lepszy byłby osobny użytkownik tylko do odczytu. Jego założenie wymaga
  ustawienia hasła w bazie, czyli osobnej decyzji i kroku właściciela; to możliwe utwardzenie na
  później, nie warunek startu.
- `SUPABASE_ACCESS_TOKEN` to token konta Supabase z szerokimi prawami (zarządzanie projektem,
  wdrażanie funkcji). Dlatego trzymany wyłącznie w `agent-control`, które musi być ograniczone do
  `main`.

## Kroki właściciela (jedno posiedzenie przy komputerze, ok. 15 minut)

Zrób je w tej kolejności. Wartości nigdy nie wklejaj w czacie ani w komentarzach.

### Krok 1 — ogranicz trzy środowiska do gałęzi `main` (przed wpisaniem sekretów)

Bez tego każdy job na dowolnej gałęzi, który poda nazwę środowiska, dostałby sekret.

1. Otwórz https://github.com/krzysztofsyska/skillcheck-core/settings/environments
2. Kliknij `auto-migrate` (jeśli go nie ma: **New environment** → nazwa `auto-migrate` →
   **Configure environment**).
3. **Required reviewers:** zostaw puste (droga B ma działać bez kliknięcia).
4. **Deployment branches and tags** → wybierz **Selected branches and tags** → **Add deployment
   branch or tag rule** → wpisz `main` → **Add rule**.
5. Kliknij **Save protection rules**.
6. Powtórz punkty 2–5 dla `backup-drill` i dla `agent-control`.

### Krok 2 — sekret nocnej próby odtworzenia kopii

1. Otwórz https://supabase.com/dashboard/project/wsvjawuikxfzjyivxgsu?showConnect=true
2. Wybierz **Session pooler** (nie „Transaction pooler”). Skopiuj adres URI.
3. W skopiowanym adresie zamień `[YOUR-PASSWORD]` na hasło bazy (to, które ustawiłeś 16.11.2026)
   i dopisz na końcu `?sslmode=require`.
4. Otwórz https://github.com/krzysztofsyska/skillcheck-core/settings/environments → `backup-drill`
   → **Environment secrets** → **Add environment secret** (nie „Repository secret”).
5. **Name:** `BACKUP_DRILL_DATABASE_URL`, **Value:** adres z punktu 3 → **Add secret**.

### Krok 3 — token Supabase (dowód kopii i #461)

1. Otwórz https://supabase.com/dashboard/account/tokens → **Generate new token**.
2. Nazwa: `skillcheck-agent-control`. Skopiuj token (pokazuje się tylko raz).
3. Otwórz https://github.com/krzysztofsyska/skillcheck-core/settings/environments → `agent-control`
   → **Environment secrets** → **Add environment secret**.
4. **Name:** `SUPABASE_ACCESS_TOKEN`, **Value:** token → **Add secret**.

### Krok 4 — wykonawca migracji drogi B (na końcu)

1. W GitHubie: `auto-migrate` → **Environment secrets** → **Add environment secret**.
2. **Name:** `AUTO_MIGRATE_DATABASE_URL`, **Value:** ten sam adres co w kroku 2 (Session pooler,
   z hasłem i `?sslmode=require`) → **Add secret**.
3. Zalecane (szyfrowanie z weryfikacją serwera): otwórz
   https://supabase.com/dashboard/project/wsvjawuikxfzjyivxgsu/database/settings → **SSL
   Configuration** → **Download certificate**. Otwórz pobrany plik w Notatniku, skopiuj całą
   treść. W GitHubie: `auto-migrate` → **Add environment secret** → **Name:**
   `AUTO_MIGRATE_DATABASE_CA_CERT`, **Value:** treść pliku → **Add secret**.

Krok 4 jest ostatni celowo: droga B ma ruszyć dopiero, gdy jest dowód świeżej kopii (krok 3)
i działa próba odtworzenia (krok 2).

## Co sprawdza agent po krokach właściciela (bez proszenia go)

1. Następna noc, 02:41 UTC (03:41 w Polsce): przebieg `backup-restore-drill` — oczekiwany PASS
   w podsumowaniu (liczby wierszy, kody SQLSTATE; bez danych). `SOURCE_NOT_READ_ONLY`,
   `SOURCE_URL_TLS_REQUIRED` albo brak połączenia → agent zgłasza blokadę z kodem i poprawką.
2. Najbliższy przebieg `auto-release`: job `executor` → `ready=true`; w jobie `publish`
   zmienna `SUPABASE_ACCESS_TOKEN` jest ustawiona (log pokazuje `***`, nie wartość).
3. Dowód świeżej kopii widać dopiero przy wydaniu z migracją. Gdy pojawi się kod:
   - `BACKUP_EVIDENCE_MISSING` — token nie działa albo nie ma prawa odczytu kopii;
   - `BACKUP_NOT_COMPLETED` — Supabase nie zwraca żadnej ukończonej kopii; to może oznaczać, że
     plan projektu nie ma codziennych kopii — wtedy to pytanie o koszt do właściciela (TAK/NIE),
     a droga B stoi;
   - `BACKUP_STALE` — najnowsza kopia starsza niż 24 h.
4. Pierwsza migracja dodająca, która przejdzie drogą B: agent sprawdza w logu jobu `migrate`
   linie `applied <plik> sha256=…`, wpis w rejestrze migracji i scalenie wydania. Kasująca lub
   przerabiająca dane migracja ma zostać zatrzymana i czekać na drogę A — to też jest sprawdzenie.
5. #461 etap 2 (osobny PR i osobny przegląd): dopiero po jednym prawdziwym, potwierdzonym
   wdrożeniu workera z dokładnego SHA zamienić blokadę `WORKER_DEPLOY_REQUIRED` w krok wydania.
   Do tego czasu bramka zostaje.

## Wyłączenie drogi B

Usuń sekret `AUTO_MIGRATE_DATABASE_URL` ze środowiska `auto-migrate`. Następny przebieg wraca do
`MIGRATION_EXECUTOR_UNAVAILABLE`, a migracje znów idą tylko drogą A. Kod nie wymaga zmiany.
