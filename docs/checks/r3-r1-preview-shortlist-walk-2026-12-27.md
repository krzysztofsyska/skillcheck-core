# R0/R1/R3 — cztery brakujące punkty shortlisty (27.12.2026)

Zadanie SC-008b, issue #703. Dotyczy tylko punktów NOT RUN z
`docs/checks/r3-r1-preview-shortlist-walk-2026-12-25.md` (PR #943).

**Wynik: 3 punkty PASS na lokalnie uruchomionej aplikacji z bazą Preview, 1 punkt NOT RUN. Na samym
wdrożeniu Preview w Vercel nie sprawdzono żadnego z nich.**

## Na czym

- Kod: `integration@9274f83a78ee3ecb8f47adb64688c23fc32621d1`, uruchomiony lokalnie (`next dev`, Next.js 16.4.3).
  Flagi `AC_PAIRED_SHEETS_PREVIEW` i `COMPETENCY_CANDIDATE_PREVIEW` włączone jak na Preview.
- Baza: `skillcheck-preview` (`orbyscrupgnupifzlqxp`), klucz publiczny i zwykłe logowanie przez `/login`.
- Wdrożenie Preview tego commita (`dpl_cvRiAcNxTcHeA6MwbBLLM4JqGLH9`) jest READY, ale przekierowuje na logowanie
  Vercel. Linku omijającego ochronę nie tworzono (polecenie w #367: nie obchodzić ochrony Vercel).
- Chromium (Playwright), 1100×900, każde konto w osobnej sesji. Czerwona lub pomarańczowa plakietka na zrzutach
  pochodzi z trybu deweloperskiego Next.js; w logu odpowiada jej ostrzeżenie, że nagłówek CSP blokuje `eval()`.

Tylko dane fikcyjne. Nikomu nic nie wysłano, AI nie wywołano, produkcji, ustawień i sekretów nie dotykano.

## Wyniki

Rekrutacja „Rekrutacja testowa SC-008b shortlista”.

| # | Punkt | Konto | Wynik | Co widać |
|---|---|---|---|---|
| 1 | Przypisany asesor oddaje arkusz po usunięciu finalistki (Ewa) | asesor 1; usuwa asesor 2 | PASS | Właściciel przypisał parę do etapu 1. Asesor 1 wypełnił arkusz, asesor 2 usunął Ewę z shortlisty, asesor 1 kliknął „Oddaj swój arkusz”: „Nie zapisano, bo tej osoby nie ma teraz na shortliście. Dodaj ją do shortlisty w nowej karcie, a potem wróć tutaj i zapisz ponownie.” Wpisana treść została. W bazie: 0 oddanych arkuszy (zrzut 01) |
| 2 | F6: osoba spoza shortlisty bez wydanego dostępu (Filip) | asesor 1 | PASS | „Tej osoby nie ma na shortliście. Nowy link do testu możesz wydać dopiero po dodaniu jej do shortlisty.”, bez zdania o odwołaniu dostępu i bez przycisku wydania. W bazie: 0 dostępów (zrzut 02) |
| 3a | Zmiana CV osoby, która jest na shortliście (Grażyna) | asesor 2 | PASS | Analiza: „Wynik nieaktualny · wersja 1” i „Nie można zatwierdzić go jako aktualnego.” Shortlista: „Ten wybór opiera się na starszej analizie, starszym przeglądzie albo danych zmienionych po dodaniu…” |
| 3b | Nieaktualna analiza, osoba usunięta z shortlisty | asesor 2 | PASS | „Nie można teraz dodać tej osoby do shortlisty. Wynik jest nieaktualny. Uruchom nową analizę i zatwierdź jej wynik.”, bez przycisku „Dodaj”. Na ekranie zadań nie ma przycisku wydania testu (zrzut 03) |
| 4 | Strona kandydata z linkiem, komunikat po #946 | — | NOT RUN | Lokalna aplikacja nie ma połączenia pośrednika testu z bazą Preview: jego hasło jest sekretem tylko w Vercelu. Zostaje dowód z PR #946 (przeglądarka na PostgreSQL 16) |

## Obserwacja (nie oceniono jako błąd)

Między 3a i 3b, gdy Grażyna była jeszcze na shortliście, ekran zadań nadal pokazywał „Wydaj dostęp do tej wersji”
i nie wspominał o nieaktualnej analizie; mówi o niej tylko ekran analizy. Reguła R1 wymaga samej obecności na
shortliście, więc jest to z nią zgodne. Przycisku nie kliknięto.

## Nie sprawdzano (NOT RUN)

- Wszystkie cztery punkty na wdrożeniu Preview w Vercel; punkt 4 także lokalnie.
- Ponowne oddanie arkusza po powrocie Ewy na shortlistę (widziano tylko, że przycisk „Oddaj swój arkusz” jest dostępny).
- `npm run typecheck`, `npm run build` i testy lokalnie: kod się nie zmienił.

## Dane testowe zostawione w bazie Preview

- Ewa: znów na shortliście (nowy wpis); para asesorów 1 i 2 przypisana do etapu 1, bez oddanych arkuszy.
- Grażyna: poza shortlistą, CV z dopisanym zdaniem testowym, analiza nieaktualna.
- Hasła kont `r3-ac-walk-owner`, `-asesor1` i `-asesor2` zmieniono na czas testu, a potem zastąpiono losowymi,
  których nikt nie zna.
