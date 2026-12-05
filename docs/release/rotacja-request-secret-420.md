# Rotacja `request_secret_current` (#420) — procedura

TASK: #420, część „Osobno, z tego samego dnia” · LEVEL: L3 (sekrety) · SCOPE: OPERATIONS ·
stan na 05.12.2026

Ten plik niczego nie zmienia. Opisuje, jak unieważnić sekret formularza zgłoszeń sprzedażowych
`private.sales_lead_settings.request_secret_current`, odsłonięty 11.11.2026 w dwóch sesjach agentów.

**Hasła bazy produkcyjnej nie zmieniamy ponownie.** Jego rotacja jest zrobiona i sprawdzona
(#420: 16.11.2026, przebieg `db-migrate-production` 43919976736 w trybie `inspect`, sukces).

## Jak działa ten sekret (z kodu)

- Migracja `supabase/migrations/20261007000200_sales_leads.sql`, opis:
  `docs/sc-sales-006a-lead-architecture.md`, sekcja „Rotacja sekretu”.
- Formularz `/rozmowa` (`app/rozmowa/actions.ts`) podpisuje zgłoszenie wartością z Vercela
  `SALES_LEAD_REQUEST_SECRET`; baza (`submit_sales_lead`) przyjmuje podpis z
  `request_secret_current` **albo** — dopóki nie jest pusty — z `request_secret_previous`.
- Jedyna dozwolona zmiana: `private.rotate_sales_lead_request_secret(new_secret)` (obecny →
  poprzedni, nowy → obecny, znacznik czasu), a po **co najmniej 60 minutach**
  `private.retire_sales_lead_previous_secret()` (czyści poprzedni). Obie bez prawa wywołania dla
  `anon` i `authenticated`; wywołuje je właściciel funkcji (`postgres`), czyli migracja.
- Wniosek: **sama rotacja nie wystarcza.** Odsłonięta wartość przechodzi do „poprzedniego” i nadal
  podpisuje ważne zgłoszenia, dopóki nie zostanie wyczyszczona. Sprawa #420 jest zamknięta dopiero
  po drugim kroku (retire).
- Formularz na stronie działa tylko, gdy w Vercelu Production jest `SALES_LEADS_ENABLED=true`,
  a w bazie `leads_enabled=true`. Uwaga: migracja `20261102090000_sales_leads_enable.sql` włączyła
  `leads_enabled` wszędzie, gdzie był ustawiony sekret — na produkcji baza najpewniej przyjmuje
  podpisane zgłoszenia. Ktoś, kto zna odsłoniętą wartość, mógłby więc wysłać zgłoszenie z pominięciem
  strony, nawet przy wyłączonym formularzu. To główny powód rotacji.

## Krok 0 — sprawdzenie stanu (agent, tylko odczyt, bez wartości)

1. Supabase MCP z `read_only=true` dla `wsvjawuikxfzjyivxgsu` (AGENTS.md, zasada 2). Najpierw lista
   kolumn (`information_schema.columns`), potem wyłącznie test obecności (zasada 6, nigdy `select *`):

   ```sql
   select leads_enabled,
          request_secret_current is not null              as current_set,
          octet_length(request_secret_current) >= 32      as current_ok,
          request_secret_previous is not null             as previous_set,
          request_secret_rotated_at
   from private.sales_lead_settings;
   ```

2. Vercel, projekt `skillcheck-core`, środowisko Production, bez odszyfrowywania: czy istnieje
   `SALES_LEAD_REQUEST_SECRET` (tylko nazwa) i czy `SALES_LEADS_ENABLED` ma wartość `true` (to
   zwykła flaga, nie sekret; jeśli jest zapisana jako „sensitive”, liczy się tylko jej obecność
   i wtedy przyjmujemy, że formularz może być włączony).
3. Wybór wariantu:

| Wynik | Co dalej |
|---|---|
| `current_set = false` | odsłoniętej wartości nie ma już w bazie — sprawdzić tylko, czy nie została w Vercelu (nazwa `SALES_LEAD_REQUEST_SECRET`); jeśli nie ma, zamknąć tę część #420 |
| `previous_set = true` | poprzednia rotacja nie została dokończona: najpierw migracja M2 (retire), potem wariant A lub B |
| w Production brak `SALES_LEADS_ENABLED=true` (formularz na stronie wyłączony; `leads_enabled` w bazie bez znaczenia) | **wariant A** (zalecany) |
| `SALES_LEADS_ENABLED=true` w Production albo nie da się tego ustalić | **wariant B** — najpierw pytanie TAK/NIE do właściciela |

## Wariant A — formularz wyłączony (zalecany, nikt nie widzi nowej wartości)

Nowa wartość powstaje w samej bazie, w chwili wykonania migracji. Nie ma jej w repozytorium,
w logach, w czacie ani u właściciela. Właściciel niczego nie kopiuje.

Dwie migracje, **dwa osobne wydania**, bo między nimi musi minąć ≥ 60 minut. Zmieniają dane, więc
droga B ich nie wypuści (`NON_ADDITIVE_SQL`) — idą drogą A (`db-migrate-production`, zatwierdzenie
właściciela, `docs/release/db-migrate-production.md`).

**M1 — rotacja** (np. `supabase/migrations/<data>_sc420_rotate_sales_lead_secret.sql`):

```sql
-- #420: unieważnia wartość odsłoniętą 11.11.2026. Nowa wartość powstaje tutaj, nigdzie nie jest
-- zapisana poza bazą. 2 losowe UUID v4 (244 bity losowości) -> sha256 -> 64 znaki hex.
begin;

select private.rotate_sales_lead_request_secret(
  encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex')
);

commit;
```

**M2 — wyczyszczenie poprzedniej wartości** (osobne wydanie, najwcześniej 60 minut po M1;
najprościej następnego dnia):

```sql
-- #420: odsłonięta wartość przestaje działać także jako „poprzednia”.
begin;

select private.retire_sales_lead_previous_secret();

commit;
```

Oba pliki muszą mieć dokładnie jedną samodzielną linię `begin;` (pierwsze polecenie) i jedną
`commit;` (ostatnie) — inaczej `tools/db-migrate/apply.mjs` (`unframe`) odmówi wykonania. Przed
otwarciem PR wykonawca sprawdza to lokalnie funkcją `unframe` i pełnym łańcuchem migracji w CI.

Zachowanie bezpieczne z kodu funkcji:

- M1 przy niedokończonej poprzedniej rotacji kończy się `sales_lead_secret_rotation_busy` i nic
  nie zmienia (migracja się wycofuje, nic nie przepada).
- M2 za wcześnie kończy się `sales_lead_secret_history_open` i nic nie zmienia — wtedy wystarczy
  uruchomić ją później.
- Na świeżej bazie w CI (wiersz ustawień z pustymi sekretami) M1 tylko ustawia pierwszą wartość,
  a M2 nic nie robi — pełny łańcuch migracji w testach przechodzi.
- Nocna próba kopii pomija dane tej tabeli (kolumny z sekretem), więc wartość nie trafia na
  maszynę GitHuba.
- Rejestr migracji zapisuje treść pliku (`statements`) — jest w nim tylko wywołanie funkcji, nie
  wartość.

Skutek uboczny: późniejsze włączenie formularza wymaga nowej rotacji ze znaną wartością
(wariant B), bo obecnej nikt nie zna. To zamierzone.

Kto co robi:

1. Wykonawca: osobny PR z M1 (L3, przegląd niezależny), po scaleniu i wydaniu na `main` — link dla
   właściciela do zatwierdzenia `db-migrate-production` z dokładnym SHA i nazwą pliku.
2. Właściciel: jedno zatwierdzenie (link i co kliknąć — w `docs/release/db-migrate-production.md`).
3. Wykonawca: krok 0 ponownie → oczekiwane `previous_set = true`, `request_secret_rotated_at`
   ustawione. Potem osobny PR z M2, ten sam tryb.
4. Właściciel: drugie zatwierdzenie.
5. Wykonawca: krok 0 → oczekiwane `current_ok = true`, `previous_set = false`. Komentarz w #420
   (bez wartości) i zamknięcie tej części.

## Wariant B — formularz włączony na produkcji

Wartość w Vercelu i w bazie musi być ta sama, więc ktoś musi ją znać. Agent nie zmienia sekretów
Production (zasada 3), a właściciel nie otwiera panelu SQL Supabase. Rekomendacja: najpierw
wyłączyć formularz (TAK/NIE do właściciela: „Czy wyłączyć formularz /rozmowa na czas wymiany
sekretu? Polecam TAK — wymiana przechodzi wtedy bez kopiowania sekretów, a formularz można włączyć
ponownie po nowej wymianie”), potem wariant A. Gdy właściciel woli zostawić formularz, wymiana ze znaną
wartością to osobna decyzja i osobna instrukcja — nie w tym pliku.

## Pozostałe sekrety robocze

`private.cv_bulk_settings.worker_secret` i `private.sales_mail_settings.worker_secret` nie były
odsłonięte (#420). Ten plik ich nie dotyczy.
