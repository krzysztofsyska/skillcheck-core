# SC-019e — audyt issue #590: faktura korygująca po zwrocie płatności Stripe na żywo (18.12.2026)

Zadanie: sprawdzić, czy kod już scalony w PR #591 (PRESELEKCJA na żywo, faktura VAT i korekta)
i PR #664 (SC-019c, WERYFIKACJA i ASSESSMENT CENTER na żywo za flagą
`SC19_LIVE_EXTENDED_PACKAGES_ENABLED`) spełnia warunki z issue #590. Audyt bez połączenia
z produkcją, Stripe ani Fakturownią; kod płatności i zasady księgowe bez zmian. Dodane są tylko
testy offline (atrapa Fakturowni i Stripe) w `tests/sc19-stripe-live.test.mjs`.

## Krótko

Prawie wszystko z #590 działa i jest sprawdzone testami. Dwie rzeczy działają inaczej, niż
zapisano w #590, ale tak, jak przyjęto w przejrzanym i scalonym PR #591 (opis poniżej).
Jedna rzecz jest luką: korekta powstaje po zdarzeniu `charge.refunded`, bez sprawdzenia, czy
sam zwrot ma status „udany” (`refund.updated` nie jest obsługiwane). To pytanie do właściciela.

## Tabela

Oznaczenia: **SPEŁNIONE** — kod i test to pokazują; **INACZEJ, ALE PRZYJĘTE** — kod robi to
inaczej niż #590, zgodnie z przejrzanym kontraktem; **LUKA** — brak.

| # | Warunek z #590 | Wynik | Gdzie (kod) | Dowód (test) |
|---|---|---|---|---|
| 1 | Jedna korekta na zwrot, bez dubli przy powtórkach webhooka | SPEŁNIONE | `lib/sc19-stripe-invoices.ts:244-305` (`issueCorrection`: oid `core-korekta:<zamówienie>:<suma>`, wyszukanie po oid przy utraconej odpowiedzi); baza: klucz `(order_id, refunded_total)` w `supabase/migrations/20261122090000_r7_stripe_live_invoices.sql:100` | `tests/sc19-stripe-live.test.mjs`: „refund: partial then full refund get one correction each; duplicates and an older event issue nothing”, „Codex P1 (#591): a correction whose response was lost is found by oid…”; `tests/sc19-stripe-database.test.mjs`: „R7 live: … refunds only grow, accounting rows immutable”, „R7 SC-019c: … one correction per refund total” |
| 2 | Bez dubli przy równoczesnych dostawach | SPEŁNIONE | dzierżawa korekty na wierszu zwrotu: `lib/sc19-stripe-invoices.ts:249-250` i `leaseCorrection` (`:443-449`); dzierżawa faktury: `claim` | `tests/sc19-stripe-database.test.mjs` „R7 live: …” (dwie równoczesne próby: jedna wygrywa, druga `busy`); `tests/sc19-stripe-live.test.mjs` „invoice: a lost Fakturownia response…” (zajęta dzierżawa → `retry`, nic nie wysłane) |
| 3 | „Jedna korekta na każdy zwrot” | INACZEJ, ALE PRZYJĘTE | korekta jest na **łączną** kwotę zwrotów (`amount_refunded` z API Stripe), od ostatniej wystawionej korekty do bieżącej sumy: `lib/sc19-stripe-invoices.ts:241-243, 263-276` | kontrakt PR #591 (pkt 3 opisu: „one correction … per cumulative total … a later larger refund supersedes one not corrected yet, so documents never overlap”); test „refund: a later, larger refund supersedes one not yet corrected”. Skutek: dwa zwroty, które przyjdą, zanim pierwsza korekta się uda, dają jedną korektę na ich sumę. Kwoty się zgadzają, dokumentów nie przybywa ponad zwroty. |
| 4 | Korekta także po `refund.updated` ze statusem „succeeded” | LUKA | obsługiwane jest tylko `charge.refunded`: `lib/sc19-stripe-provider.ts:431`; webhook zapisuje tylko 3 zdarzenia: `lib/billing-stripe-ops.ts:40` | nowy test „SC-019e (#590): current contract — corrections follow charge.refunded only…” (utrwala stan dzisiejszy) i `test.todo` „correction only after the refund status is succeeded” (ten `test.todo` został zastąpiony testami SC-019f, zob. sekcja „Aktualizacja” niżej). Kod nie czyta statusu samego zwrotu; jeśli zwrot w Stripe zostanie utworzony jako oczekujący i potem się nie uda, korekta może już być wystawiona (do potwierdzenia w dokumentacji Stripe dla BLIK / Przelewy24; przy kartach zwrot zwykle udaje się od razu). Zob. pytanie 1. |
| 5 | Zwrot częściowy → korekta tylko na zwróconą kwotę | SPEŁNIONE | `lib/sc19-stripe-invoices.ts:276` (przed = kwota zamówienia − poprzednie korekty, po = kwota zamówienia − suma zwrotów) | „refund: partial then full refund…” (−200,00 zł, potem −400,00 zł z 600,00 zł); „Codex P1 (#591)…” (suma korekt = 300 zł przy zwrocie 300 zł); baza: „R7 SC-019c…” (−499,00 i −1 000,00 zł) |
| 6 | Kwoty z zamówienia i ze Stripe, nigdy przeliczane z cennika | SPEŁNIONE | kwota zwrotu z API Stripe, nie z treści zdarzenia: `lib/sc19-stripe-provider.ts:437-445`; podstawa z `order.amountMinor` sprawdzona z Stripe (`checkFacts`, `:156-161`); zwrot większy niż zapłata → `ignored` (`:229`) | „webhook charge.refunded: signed, re-read from the API…” (treść mówi 99999, korekta na 15000 z API) |
| 7 | Brak faktury VAT → brak korekty i status widoczny dla operatora | INACZEJ, ALE PRZYJĘTE | gdy faktury jeszcze nie ma, kod najpierw próbuje ją wystawić, a korektę dopiero po niej (`lib/sc19-stripe-invoices.ts:231-237`); jeśli się nie da — `retry` (Stripe powtarza do ok. 3 dni), korekty nie ma. Zakup kontrolny KTIG (NIP sprzedawcy) — ani faktury, ani korekty (`:248`). Operator widzi to w panelu „Fakturownia”: `lib/sc19-stripe-invoice-review.ts` (rodzaje `missing`, `failed`, `refund`) | kontrakt PR #591 („The original invoice first (it may still be waiting for a retry)”) i PR #597 (panel operatora); testy: „refund: partial then full…” (najpierw `vat`, potem `correction`), „KTIG control purchase…”, `tests/sc19-stripe-invoice-review.test.mjs` „a LIVE refund with no correction started is listed…”, „a paid LIVE order with no invoice row is listed as missing…”. Zob. pytanie 2. |
| 8 | Błąd Fakturowni nigdy nie zmienia zamówienia ani pakietu | SPEŁNIONE | faktura idzie po zatwierdzonym przyznaniu pakietu i go nie cofa (`afterStripePayment`, `:325-328`); magazyn faktur nie ma żadnej metody zmieniającej zamówienie, pakiet ani pulę CV (`InvoiceStore`, `:77-107`) | „orchestration: … the grant is never undone”; baza: „R7 SC-019c…” (zwrot nie zabiera CV ani pakietu); **nowy** „SC-019e (#590): a failing Fakturownia … touches only accounting rows, never the order or the package” |
| 9 | Logi bez danych kupującego | SPEŁNIONE | logi mają tylko stałe kody i numer próby: `lib/sc19-stripe-invoices.ts:182, 212, 298, 328, 339` | **nowy** „SC-019e (#590): a failing Fakturownia logs fixed codes only (no buyer data)…” — przechwytuje logi przy błędach faktury i korekty; sprawdzone, że test pada, gdy do logu doda się NIP |
| 10 | Tryb testowy nigdy nie dotyka Fakturowni | SPEŁNIONE | `liveStripe` (`lib/sc19-stripe-invoices.ts:150`); zdarzenie z innego trybu → `ignored` (`lib/sc19-stripe-provider.ts:434`) | „invoice: only live, paid Stripe payments; test payments … get nothing”, „webhook charge.refunded: … other mode ignored”; **nowy** „SC-019e (#590): a refund of a TEST-mode Stripe order never reaches Fakturownia and records nothing” |
| 11 | Czy po zwrocie zabierać pakiet — nie tutaj | SPEŁNIONE (poza zakresem) | zwrot nie zmienia pakietu ani puli CV; operator koryguje ręcznie (znany punkt z PR #591 i #664) | baza: „R7 live: …” i „R7 SC-019c: …” (CV nie zabrane) |
| 12 | Bezpieczeństwo: tylko istniejące zmienne `FAKTUROWNIA_*`, podpis webhooka sprawdzany | SPEŁNIONE | `stripeInvoiceClient` (`:311-313`); podpis przed jakimkolwiek odczytem (`lib/sc19-stripe-provider.ts:424-425`) | „webhook charge.refunded: signed…” (zły podpis → nic nie czytane) |

## Aktualizacja: kod SC-019f zamykający lukę (decyzja właściciela oczekująca)

Dwie zasady z audytu (korekta dopiero po udanym zwrocie; przy zwrocie bez faktury najpierw faktura)
czekają na decyzję właściciela (TAK/NIE). Kod SC-019f przygotowano pod tę zasadę, ale nie jest ona
zapisana w `docs/DECYZJE.md`; zmiana webhooka na żywo w Stripe wymaga osobnej zgody właściciela.

- Warunek 4 — **luka zamykana przez SC-019f** (decyzja właściciela oczekująca) (gałąź `claude/sweet-shannon-oculhg-sc019f-refund-succeeded`,
  stos na PR #679). Korekta powstaje tylko na zwroty, które Stripe podaje jako `succeeded`. Kwota
  korekty to suma udanych zwrotów płatności, odczytana z API Stripe (`GET /v1/refunds`, wszystkie
  strony), nie z treści zdarzenia i nie z cennika. Zwroty oczekujące, nieudane i anulowane się nie
  liczą. Zwrot, który z oczekującego stanie się udany, zostaje podjęty przez `refund.updated`
  (i przez `charge.refunded`). Kod: `lib/sc19-stripe-provider.ts` (`verifyRefund`,
  `succeededRefundTotal`); zdarzenie `refund.updated` dodane do konfiguracji webhooka
  (`lib/billing-stripe-ops.ts`, `STRIPE_WEBHOOK_EVENTS`), a sprawdzenie stanu pokazuje brakujące
  zdarzenia istniejącego endpointu (`webhookMissingEvents`). Testy: „SC-019f: …” w
  `tests/sc19-stripe-live.test.mjs` (zastąpiły `test.todo`).
- Warunek 7 — kod zostawia obecną zasadę (najpierw faktura VAT, potem korekta); zasada czeka na
  decyzję właściciela (TAK/NIE).
- Do zrobienia poza kodem: dopisanie `refund.updated` do istniejącego endpointu webhooka na żywo
  w Stripe — działanie zewnętrzne, czeka na właściciela. Do tego czasu zwrot, który najpierw
  czeka, a udaje się później, dostanie korektę dopiero przy kolejnym `charge.refunded` tej płatności.

## Wniosek (stan audytu przed SC-019f)

- Warunki 1, 2, 5, 6, 8, 9, 10, 11, 12 — spełnione; nowe testy domykają brak dowodu dla logów,
  braku zmian w zamówieniu i zwrotu w trybie testowym.
- Warunki 3 i 7 — działają inaczej niż tekst #590, zgodnie z przejrzanym i scalonym PR #591;
  wyniki są poprawne kwotowo i nic nie znika bez śladu (panel operatora).
- Warunek 4 — luka: brak obsługi `refund.updated` i statusu zwrotu. Zmiana wymaga decyzji
  właściciela (zasada wystawiania korekty) i zmiany ustawień webhooka na żywo w Stripe.
- Issue #590 można zamknąć po odpowiedziach na pytania poniżej (przy odpowiedzi „TAK” na
  pytanie 1 — po osobnym zadaniu z tą zmianą). Ten audyt go nie zamyka.

## Pytania do właściciela (TAK/NIE)

1. **Czy korekta ma powstawać dopiero, gdy Stripe potwierdzi, że zwrot się udał** (dodać
   obsługę zdarzenia `refund.updated` i sprawdzać status zwrotu)? **Polecam TAK** — przy BLIK
   i Przelewy24 zwrot może najpierw czekać, a korekta na zwrot, który się nie udał, trzeba by
   potem odkręcać ręcznie. Wymaga osobnego zadania i zmiany zdarzeń webhooka na żywo w Stripe.
2. **Czy zostawić obecną zasadę: przy zwrocie bez wystawionej faktury najpierw faktura VAT,
   potem korekta** (zamiast „bez faktury — bez korekty”, jak w #590)? **Polecam TAK** — każda
   prawdziwa sprzedaż ma swoją fakturę, a zwrot ma korektę do niej; tak działa przejrzany
   PR #591, a operator widzi każdy brak w panelu „Fakturownia”.
