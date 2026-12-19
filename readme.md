# TubePolish

TubePolish to projekt pracy inżynierskiej: aplikacja webowa, która pomaga twórcom YouTube obejrzeć i ocenić przygotowaną przez nich miniaturę razem z tytułem filmu.

## Główny przepływ

1. Użytkownik przesyła miniaturę i wpisuje tytuł filmu.
2. Aplikacja pokazuje tę samą miniaturę w kilku układach przypominających YouTube, m.in. na stronie głównej, w panelu bocznym i na urządzeniu mobilnym.
3. Moduł analityczny prezentuje wyniki czterech kryteriów oraz łączny score jakości miniatury. Wyniki wskazują też miejsca w kadrze, których dotyczą, oraz fragmenty tytułu odpowiedzialne za lukę informacyjną.

Podgląd tytułu uwzględnia ograniczenia miejsca w poszczególnych układach, aby pokazać, gdzie tekst zostanie ucięty. Tryb jasny i ciemny oraz test rozmycia pomagają ocenić miniaturę w różnych warunkach. Przed analizą miniaturę można poprawić suwakami jasności, kontrastu i nasycenia.

## Kryteria analizy

- **Luka informacyjna:** czy tytuł wraz z obrazem buduje uzasadnioną ciekawość.
- **Czytelność przy krótkiej ekspozycji:** czy główny motyw i tekst są zrozumiałe w małym rozmiarze.
- **Prostota i punkt skupienia:** ile elementów konkuruje z głównym motywem.
- **Wyróżnianie się:** czy kontrast i kolor pomagają zwrócić uwagę na istotny element.

Łączny wynik jest oceną projektu według przyjętych kryteriów, a nie prognozą CTR. Empiryczna prognoza CTR wymaga odpowiednich danych o wyświetleniach i kliknięciach oraz walidacji modelu.

## Generator miniatur

Panel AI creator tworzy miniatury z opisu tekstu i pozwala poprawiać miniaturę, która jest już w podglądzie. Frontend wysyła prompt do `POST /generate`, a backend wywołuje wybranego dostawcę obrazów i zwraca obraz w proporcjach 16:9. Panel pokazuje model, szacowany koszt jednego obrazu i koszt wybranej liczby wariantów.

Backend obsługuje dwa źródła obrazów:

- **Nano Banana API** z serwisu `api.nanobananaapi.ai`, który odsprzedaje modele obrazowe Google. Klucz ustawia się zmienną `NANOBANANA_API_KEY`. Koszt wynosi około 0,02 USD za obraz, a nowe konta zaczynają z darmowymi kredytami. Serwis przyjmuje obraz wejściowy tylko jako publiczny adres URL, więc przy edycji backend najpierw wysyła miniaturę na tymczasowy hosting. Gdy główny hosting odrzuci plik, backend ponawia publikację na hostingu zapasowym (`NANOBANANA_UPLOAD_FALLBACK_URL`).
- **Cloudflare Workers AI** z modelem `@cf/black-forest-labs/flux-1-schnell`. Warstwa darmowa nie wymaga karty płatniczej i pozwala zużyć 10 tysięcy neuronów dziennie, co wystarcza na kilkaset miniatur. Jeśli wynik ma proporcje inne niż 16:9, backend przycina go centralnie do tego formatu.

Gdy oba dostawcy są skonfigurowani, panel pozwala wybrać silnik dla pojedynczego żądania. Domyślnie używany jest Nano Banana API, jeśli ma klucz, w przeciwnym razie Cloudflare. Zmienna `IMAGE_PROVIDER` wymusza domyślny wybór, a pole `provider` w żądaniu wskazuje dostawcę bez zmiany konfiguracji serwera.

Model obrazowy Google nie jest oferowany w panelu, bo jego warstwa darmowa nie ma limitu dla obrazów, a cena listowa wynosi 0,0336 USD za obraz 1K i 0,0504 USD za obraz 2K. Klucz `GEMINI_API_KEY` nadal obsługuje analizę miniatur. Wpisanie `IMAGE_PROVIDER=gemini` w `backend/.env` przywraca model Google jako domyślny silnik generowania.

Trzecim, opcjonalnym silnikiem jest **Puter.js** (`frontend/src/lib/puter.ts`). Działa wyłącznie w przeglądarce i nie wymaga klucza API. Użytkownik loguje się do własnego konta Puter, a Puter rozlicza jego miesięczny limit i ewentualne nadwyżki. Aplikacja nie płaci za te obrazy. Silnik obsługuje tworzenie i edycję, model `gemini-nano-banana-3`, proporcje 16:9 oraz rozmiar 1K lub 2K. Wadą jest zależność od zewnętrznego serwisu i okno logowania przy pierwszym użyciu. Silnik wyłącza się zmienną `NEXT_PUBLIC_PUTER_ENABLED=0`.

Edycja wczytanej miniatury działa z Nano Banana API albo z Puter, ponieważ oba przyjmują obraz wejściowy. Przycisk **Fix with AI** w panelu analizy otwiera kreator z gotowym promptem i wybiera Nano Banana. W trybie Cloudflare panel ukrywa opcję edycji i generuje nowy obraz.

Aby ograniczyć koszt, generuj jeden wariant naraz, używaj rozmiaru 1K i testuj interfejs na darmowym Cloudflare. Batch API Gemini jest o połowę tańszy, ale przetwarza żądania asynchronicznie, więc nie pasuje do interaktywnego panelu.

Dane do Cloudflare: identyfikator konta jest widoczny w panelu Cloudflare, a token tworzy się w sekcji API Tokens z uprawnieniem Workers AI. Oba klucze pozostają wyłącznie na backendzie.

## Edytor miniatur i separacja tła

Aplikacja posiada dedykowaną zakładkę **Editor**, która oddziela narzędzia edycyjne od podglądów feedu YouTube:

1. **Separacja osoby/obiektu od tła (AI Background Removal):** Przycisk *Separate Person from Background* wykorzystuje model U2-Net (`rembg`) na backendzie i izoluje postać twórcy jako przezroczystą warstwę PNG.
2. **Niezależna kontrola warstw:**
   - **Postać (Foreground):** regulacja jasności postaci i możliwość jej ukrycia.
   - **Tło (Background):** rozmycie tła (efekt bokeh 0-20px), przyciemnienie tła (dimming), regulacja nasycenia tła (0-200%), tryb monochromatyczny (czarno-białe tło z kolorową postacią) oraz jednolity kolor zastępczy po ukryciu warstwy tła.
3. **Korekta tonów:** Globalne suwaki jasności, kontrastu i nasycenia.
4. **Zapis na canvasie:** Przycisk *Apply to Thumbnail* renderuje złożoną kompozycję wielowarstwową do wynikowego pliku na `<canvas>`, aktualizuje miniaturę w aplikacji i przełącza do podglądu, gdzie obraz jest widoczny w układach YouTube. Kolejna wizyta w edytorze zaczyna się od zapisanego obrazu jako jednej warstwy, więc wcześniejsze ustawienia nie nakładają się ponownie. Dostępny jest także eksport do pliku oraz podgląd porównawczy *Hold to View Original*.

## Analiza miniatur

Przycisk analizy wysyła miniaturę i tytuł do `POST /analyze`. Backend mierzy właściwości obrazu, a następnie przekazuje je razem z tytułem do modelu wizyjno-językowego, który zwraca oceny czterech kryteriów, komentarze i punkty na miniaturze.

Pomiary wykonywane są bibliotekami Pillow i NumPy i obejmują jasność, kontrast RMS, średnie nasycenie, nasycenie barw, gęstość krawędzi oraz kontrast po zmniejszeniu do rozmiaru 320 na 180 pikseli, czyli w skali kafelka w kanale. Model otrzymuje te wartości jako materiał dowodowy i ocenia je razem z treścią obrazu oraz tytułu.

Odpowiedź zawiera oceny od 0 do 100 dla każdego kryterium, do trzech argumentów za i przeciw, do pięciu punktów na miniaturze ze współrzędnymi oraz do pięciu fragmentów tytułu z komentarzem. Wynik łączny liczy backend jako średnią ważoną: luka informacyjna 0,30, czytelność 0,25, prostota 0,20, wyróżnianie się 0,25, zaokrąglaną half-up. Model można zmienić zmienną `GEMINI_ANALYSIS_MODEL`; domyślnie używana jest lista modeli `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-2.5-flash-lite` i `gemini-flash-lite-latest`, wybierana kolejno, gdy pierwszy jest niedostępny.

Odpowiedź zawiera też pole `metrics` z tymi samymi pomiarami, które otrzymał model. Panel **Measured image properties** pokazuje je z krótkim opisem. Sekcja **Priority fixes** porządkuje najsłabsze ustalenia według wagi kryterium i odległości od wyniku 100, a przycisk **Fix with AI** przenosi wybrane ustalenie do kreatora miniatur. Przycisk **Export run** zapisuje tytuł, wynik, oceny, punkty i pomiary do pliku JSON, co ułatwia zbieranie danych do rozdziału weryfikacyjnego.

## Technologie

- Frontend: Next.js, React i TypeScript.
- Backend: Python i FastAPI.
- Analiza obrazu: pomiary Pillow i NumPy oraz model wizyjno-językowy Gemini do oceny tytułu i miniatury.
- Generator miniatur: Nano Banana API albo Cloudflare Workers AI, wywoływane z backendu, oraz opcjonalnie Puter.js w przeglądarce.

Prototyp wykonuje analizę i generowanie na żywo. OCR nie jest jeszcze podłączony, więc odczyt tekstu z grafiki opiera się na modelu wizyjnym.

## Uruchomienie lokalne

Frontend:

```bash
cd frontend
npm install
npm run dev
```

Backend:

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn main:app --reload
```

W pliku `backend/.env` wpisz `GEMINI_API_KEY`, który obsługuje analizę, oraz `NANOBANANA_API_KEY` albo dane Cloudflare, które obsługują generowanie. Bez klucza wybranego dostawcy `/generate` zwraca błąd 503, a reszta aplikacji działa normalnie.

Frontend będzie dostępny pod adresem `http://localhost:3000`, a dokumentacja API FastAPI pod `http://localhost:8000/docs`.

## Testy i weryfikacja

Testy backendu uruchamia się z katalogu `backend`:

```bash
./venv/bin/python -m unittest test_main
```

Skrypt `testy/zbierz_dane.py` powtarza pomiary obrazu i analizę modelu oraz zapisuje wyniki do `testy/wyniki_powtarzalnosc.json`. Wyniki tych pomiarów i test funkcjonalny opisuje rozdział 5 pracy.
