// Public copy only: never use this content to grant access or enable checkout.
// `system` / `result` are the default (not on sale) wording; `systemLive` / `resultLive` replace them only when
// livePaidPackagesOnSale() is true (R3/R7 SC-016g). Same scope and prices, present tense, no new promises.
export const futureOffers = [
  {
    name: "WERYFIKACJA",
    outcome: "Sprawdź kompetencje, zanim zainwestujesz czas w kolejne rozmowy.",
    price: "615 zł brutto",
    scope: "60 CV · do 10 testowanych osób · jedno stanowisko",
    features: ["Analiza 60 CV i shortlista do dalszej oceny", "Jeden test na osobę: 8 pytań sytuacyjnych z wyborem odpowiedzi i 4 otwarte", "Do 4 kompetencji, wspólny test i kryteria dla całej shortlisty", "Do 10 raportów indywidualnych i jeden raport porównawczy"],
    system: "SkillCheck ma przygotować propozycję testu na podstawie profilu stanowiska i kryteria oceny, zliczyć punkty z pytań zamkniętych oraz zestawić zatwierdzone wyniki w raportach.",
    systemLive: "SkillCheck przygotowuje propozycję testu na podstawie profilu stanowiska i kryteria oceny, zlicza punkty z pytań zamkniętych oraz zestawia zatwierdzone wyniki w raportach.",
    client: "Jeden rekruter z Twojej firmy określa wymagania, dostarcza CV, wybiera shortlistę i zatwierdza test przed udostępnieniem. Ocenia odpowiedzi otwarte oraz zatwierdza wynik końcowy. Kandydaci samodzielnie rozwiązują test.",
    effort: "Około 30 minut testu na osobę. Przygotowanie i ocena przez rekrutera wymagają dodatkowego czasu.",
    exercises: [],
    result: "Raport ma połączyć deklaracje z CV z wynikiem testu, wskazać dowody i tematy do wyjaśnienia. Brak danych będzie widoczny. Decyzja o zatrudnieniu pozostaje po Twojej stronie.",
    resultLive: "Raport łączy deklaracje z CV z wynikiem testu, wskazuje dowody i tematy do wyjaśnienia. Brak danych jest widoczny. Decyzja o zatrudnieniu pozostaje po Twojej stronie.",
  },
  {
    name: "ASSESSMENT CENTER",
    outcome: "Zobacz, jak finaliści działają w sytuacjach z Twojej firmy.",
    price: "1 499 zł brutto",
    scope: "50 CV · do 6 finalistów · 3 ćwiczenia na osobę",
    features: ["Analiza 50 CV i test kompetencji dla maksymalnie 6 finalistów", "Test: 8 pytań sytuacyjnych z wyborem odpowiedzi i 4 otwarte, około 30 minut", "Trzy ćwiczenia, materiały uczestnika i instrukcje dla oceniających", "Do 6 raportów indywidualnych i jeden raport porównawczy"],
    system: "SkillCheck ma przygotować propozycje materiałów i arkusze oceny oraz zestawić wyniki testu, obserwacje z ćwiczeń i uzgodnione oceny w raportach.",
    systemLive: "SkillCheck przygotowuje propozycje materiałów i arkusze oceny oraz zestawia wyniki testu, obserwacje z ćwiczeń i uzgodnione oceny w raportach.",
    client: "Twoja firma wybiera finalistów, organizuje sesję i zapewnia dwie osoby oceniające. Zatwierdzają materiały, prowadzą ćwiczenia, zapisują własne obserwacje i uzgadniają końcowe oceny z uzasadnieniem. Jedna z nich ocenia odpowiedzi otwarte i zatwierdza wynik testu.",
    effort: "Około 30 minut testu i 70 minut ćwiczeń na osobę. Instruktaż, przerwy, przygotowanie i uzgodnienie ocen wymagają dodatkowego czasu zespołu.",
    exercises: ["Analiza przypadku — 30 minut: rozwiązanie problemu związanego ze stanowiskiem", "Symulacja rozmowy — 20 minut: rozmówcę odgrywa przedstawiciel Twojej firmy", "Ustalanie priorytetów — 20 minut: wybór kolejności działań i uzasadnienie decyzji"],
    result: "Raport ma połączyć CV, test i obserwacje czterech kompetencji, każdej sprawdzanej w co najmniej dwóch ćwiczeniach. Mniejsza pula 50 CV wynika z nacisku na pogłębioną ocenę finalistów. Rozszerzenie do 7–10 osób wymaga osobnej oferty; nie jest wliczone w 1 499 zł.",
    resultLive: "Raport łączy CV, test i obserwacje czterech kompetencji, każdej sprawdzanej w co najmniej dwóch ćwiczeniach. Mniejsza pula 50 CV wynika z nacisku na pogłębioną ocenę finalistów. Rozszerzenie do 7–10 osób wymaga osobnej oferty; nie jest wliczone w 1 499 zł.",
  },
] as const;
