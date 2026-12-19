# R3 — druga próba i notatka eksperta przez ekran (HTTP), 19.12.2026

Zadanie: ROADMAP R3, issue #276 (SC-AC-SESSION). `docs/checks/r3-preview-walk-2026-12-18.md` zostawiło jako
NOT RUN: drugą próbę (pierwsza praca, informacja zwrotna, poprawiona praca, dowód zmiany) i notatkę
eksperta zapisywane przez ekran. Test bazy (`docs/checks/sc016a-ac-end-to-end-2026-11-27.md`, PR #633)
sprawdza te reguły w SQL; istniejący `tests/ac-session-http.test.mjs` sprawdza tylko ODCZYT strony. Ten krok
dodaje brakujący ZAPIS przez prawdziwe formularze strony. Tylko dane syntetyczne, bez Preview,
bez produkcji, bez wysyłek, bez migracji.

## Co sprawdza test

`tests/ac-session-second-attempt-http.test.mjs`, w grupie `npm run test:ac-session-http` (CI: `checks.yml`).
Prawdziwy serwer Next renderuje stronę sesji; test wysyła jej natywne formularze tak jak przeglądarka
bez JavaScriptu (ukryte pola akcji serwera + wpisany tekst). Granica Auth + PostgREST to syntetyczny
stateful stub.

| # | Zachowanie | Wynik |
|---|---|---|
| 1 | Pierwsza wersja: formularz tylko gdy brak zapisu; po zapisie widoczna na stronie, formularz znika; ponowne wysłanie tej samej akcji nie nadpisuje pierwszej wersji; formularze zwrotnej, poprawionej pracy i dowodu nie istnieją przed poprzednikami | PASS |
| 2 | Kolejność: pierwsza próba, informacja zwrotna asesora, poprawiona praca, dowód zmiany; do bazy trafia dokładnie ten kształt (`entry_kind`, `stage`, `entry`); na stronie widać wszystkie cztery wpisy, pierwsza wersja bez zmian obok poprawionej; raport bez punktów, rankingu i rekomendacji | PASS |
| 3 | Dowód zmiany „niewystarczające dane”: tekst dowodu nie jest zapisany (pusty), na stronie „brak danych” | PASS |
| 4 | Notatka eksperta: zapis bez etapu (`stage = null`), widoczna w raporcie dla obu asesorów, kolejna notatka dopisuje się, wcześniejsza zostaje | PASS |
| 5 | Role: rekruter spoza pary asesorów nie dostaje formularza zwrotnej ani dowodu, a powtórzenie cudzej akcji kończy się odmową bazy i niczego nie zapisuje; widz (`viewer`) dostaje 404 strony i jego akcja nie dociera do `ac_session_record_entry` | PASS |
| 6 | Sesja zamknięta: dowody widoczne, żadnych formularzy zapisu, powtórzona akcja niczego nie zmienia | PASS |

Kontrola testu: po wyłączeniu zapisu wpisów w stubie 6 z 6 podtestów zapisu pada (sprawdzone ręcznie).

## Wynik uruchomienia

- `npm ci`, `npm run typecheck`, `npm run build`: PASS (pierwsze `npm run build` zakończyło się komunikatem
  narzędzia o podatności Next.js 16.4.3, ponowienie przeszło; aktualizacja Next.js to osobny PR #646, tu bez zmian).
- `npm run test:ac-session-http` (z `.next` z `npm run build`): 16/16 PASS lokalnie (9 testów dotychczasowego
  testu odczytu + 7 nowych: test główny i 6 podtestów, wg liczenia `node --test`).

## Granice (NOT RUN i czego test nie dowodzi)

- Reguły SQL (kto jest asesorem, kolejność wpisów, niezmienność, zamknięta sesja, RLS, izolacja firm) w tym
  teście odwzorowuje stub, bo to NIE jest test bazy. Prawdziwą bazę sprawdzają
  `tests/ac-session-database.test.mjs` (podtest „second attempt”) i `tests/sc016a-ac-end-to-end-database.test.mjs`.
- Komunikaty błędów po polsku po odmowie bazy nie są asertowane w tym teście: po `revalidatePath` odpowiedź
  formularza bez JavaScriptu nie niesie stanu formularza. Mapowanie błędów jest w `actions.ts` (`failure`) i
  nie zostało tu zmienione.
- Kliknięcie w przeglądarce na Preview (z JavaScriptem) — NOT RUN: bez zmian względem
  `r3-preview-walk-2026-12-18.md`; wymagałoby osobnego przejścia na Preview.
- Zakup pakietu przez Stripe w trybie testowym i płatności na żywo — poza zakresem (R7).

Kryteria #276: zachowanie pierwszej wersji, dowód zmiany, widoczność notatki w raporcie i odmowa dla ról
bez uprawnień mają teraz dowód także na poziomie HTTP. Zamknięcie #276 należy do koordynatora.
