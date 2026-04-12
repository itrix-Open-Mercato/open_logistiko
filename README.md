<p align="center">
  <img src="./apps/mercato/public/open-mercato.svg" alt="Open Mercato logo" width="120" />
</p>

# Open Logistiko — Automated Customs Classification

> **Open Mercato AI Hackathon 2026** — zgłoszenie zespołu ITRIX

---

## Tytuł projektu

**Open Logistiko** — moduł automatycznej klasyfikacji celnej dokumentów handlowych z OCR, ekstrakcją danych i propozycją kodów HS oparty na platformie Open Mercato.

---

## Opis

Open Logistiko to end-to-end system wspomagający agentów celnych w klasyfikacji towarów. Użytkownik wgrywa zestaw dokumentów celnych (Bill of Lading, faktura handlowa, packing list) — system automatycznie grupuje je w sprawy, wykonuje OCR, wyciąga kluczowe dane, sprawdza spójność między dokumentami i proponuje kody HS z taryfikatora TARIC. Agent celny przegląda kandydatów z wyjaśnieniami, wybiera właściwy kod i zatwierdza sprawę. AI sugeruje, człowiek decyduje — pełna kontrola po stronie oficera celnego.

System jest zbudowany jako moduł platformy Open Mercato, korzystając w pełni z jej infrastruktury: Command Bus, real-time SSE, notyfikacje, fulltext search, RBAC, MCP tools, Workflows i i18n.

---

## Problem

Agencje celne codziennie ręcznie przeglądają dziesiątki stron dokumentów PDF (listy przewozowe, faktury, packing listy), przepisują dane między systemami i szukają właściwych kodów HS w bazie TARIC. Klasyfikacja jednej pozycji zajmuje 5–30 minut, pomyłka w kodzie HS oznacza kary finansowe lub zatrzymanie przesyłki na granicy. Dokumenty przychodzą w chaotycznych zestawach — różne nazwy plików, formaty, języki (EN, PL, ZH), brak spójnego zestawu.

---

## Rozwiązanie

Dwa nowe moduły Open Mercato współpracujące end-to-end:

### `document_parser` — OCR Pipeline
- Wywołuje **Mistral OCR API** (oficjalne SDK) z retry i exponential backoff
- Ocenia jakość ekstrahowanego tekstu (confidence score 0–100) i flaguje dokumenty wymagające ludzkiej weryfikacji
- Wielojęzyczny detektor dokumentów (EN/PL/ZH) jako hint do grupowania

### `customs_documents` — Customs Classification Engine

**Batch intake:** Wgraj folder z plikami → system automatycznie grupuje je w zestawy (B/L + faktura + packing list) na podstawie numerów kontenera i B/L wyciągniętych przez OCR — nie na podstawie nazwy pliku. Pliki nierozpoznane (np. deklaracja AIS) trafiają jako `kind: other`.

**Extraction:** Wyciąga kluczowe pola z każdego dokumentu — waga brutto/netto, ilość, kod HS z faktury, opis towaru, dane spedytora.

**Consistency checks:** Porównuje wartości pól między dokumentami. Różnica wagi na BL vs faktura = warning lub bloker. Automatyczna weryfikacja krzyżowa bez LLM.

**HS scoring — wieloźródłowy:**
- Fulltext search po opisach taryfowych TARIC (ISZTAR4 API)
- Boost gdy faktura zawiera już kod HS
- **RAG-like retrieval:** historyczne decyzje HS tej organizacji (token overlap na opisie towaru) jako context dla nowych klasyfikacji

**Officer flow:** Przegląd kandydatów HS z wyjaśnieniami, ręczne wprowadzenie kodu, dodawanie pozycji manualnie, zatwierdzenie sprawy. Oficer ma pełną kontrolę — AI sugeruje, człowiek decyduje.

**Real-time UX:** Eventy przez SSE (clientBroadcast) — strona szczegółów odświeża się automatycznie gdy OCR i pipeline skończą działanie. Zero pollingu.

---

## Human-in-the-Loop jako Workflow

Proces przeglądu sprawy celnej jest zdefiniowany jako **formalny workflow Open Mercato** (`customs_case_review_v1`) z krokiem `USER_TASK` dla oficera celnego.

```
customs_documents.case.consistency_checked  →  Workflow trigger
        ↓ (status = review_required)
   START
        ↓  auto
   OFFICER REVIEW  ←─── USER_TASK (SLA: 48h, rola: customs_documents.manage)
   │                     Oficer otwiera sprawę, wybiera kody HS, zatwierdza
   ├── approve ──→  AUTOMATED (CALL_API: POST /cases/:id/approve)  ──→  END
   └── reject  ──→  AUTOMATED (EMIT_EVENT: case.review_rejected)   ──→  END
```

**Dlaczego Workflow, nie prosty button:**

| Aspekt | Bez Workflow | Z Workflow (`USER_TASK`) |
|--------|-------------|--------------------------|
| Przypisanie | Powiadomienie trafia do wszystkich | Zadanie przypisane do roli z SLA |
| SLA | Brak | 48h deadline, widoczny w Task Inbox |
| Audit trail | Logi aplikacji | `WorkflowEvent` — każda decyzja z timestampem i autorem |
| Eskalacja | Manualna | `WAIT_FOR_TIMER` → auto-eskalacja do supervisora |
| Historia | Brak | Pełna historia instancji w Workflow Viewer |

Workflow jest seedowany automatycznie przy inicjalizacji tenanta (`seedDefaults`) i dostępny w edytorze wizualnym Open Mercato. Trigger filtruje eventy po `status = review_required` — tylko sprawy z blokerami trafiają do kolejki oficera.

---

## Stos technologiczny

| Warstwa | Technologie |
|---------|-------------|
| **Framework** | Open Mercato (Next.js 15, React 19, MikroORM, Awilix DI) |
| **OCR** | Mistral OCR API (`@mistralai/mistralai`) |
| **TARIC lookup** | ISZTAR4 REST API (Polska Służba Celna) + SQLite cache |
| **Database** | PostgreSQL (MikroORM, auto-generated migrations) |
| **Real-time** | Open Mercato Event Bus + DOM Event Bridge (SSE) |
| **Workflow** | Open Mercato Workflows (`USER_TASK`, event triggers, SLA) |
| **Search** | `@open-mercato/search` (fulltext indexing) |
| **AI tools** | Open Mercato MCP tools (`registerMcpTool`) |
| **Testing** | Jest (unit), Playwright (10 integration specs) |
| **i18n** | EN / PL / ES / DE (173 klucze) |

---

## Co zostało zbudowane

### Moduły (2 nowe)
```
packages/core/src/modules/document_parser/    ~620 LOC  — OCR pipeline
packages/core/src/modules/customs_documents/  ~8600 LOC — cały moduł celny
```

### API (14 endpointów z pełnym OpenAPI)
```
POST /api/customs_documents/cases                     utwórz sprawę
GET  /api/customs_documents/cases                     lista spraw z paginacją
GET  /api/customs_documents/cases/:id                 szczegóły sprawy
POST /api/customs_documents/cases/:id/documents       załącz dokumenty
GET  /api/customs_documents/cases/:id/documents       lista dokumentów
POST /api/customs_documents/cases/:id/process         OCR + klasyfikacja
GET  /api/customs_documents/cases/:id/consistency     wyniki sprawdzeń
GET  /api/customs_documents/cases/:id/line-items      pozycje towarowe
POST /api/customs_documents/cases/:id/line-items      dodaj ręcznie
POST /api/customs_documents/cases/:id/approve         zatwierdź
GET  /api/customs_documents/line-items/:id/candidates kandydaci HS
POST /api/customs_documents/line-items/:id/select-hs  wybierz kod HS
GET  /api/customs_documents/cases/:id/export          eksport CSV
GET  /api/customs_documents/reference/isztar4/enrich  dane taryfowe TARIC
```

### Platform integration (pełna)
- ✅ **Events + clientBroadcast** — real-time UI bez pollingu
- ✅ **Workflows** — `USER_TASK` review flow z SLA i audit trail (seed: `customs_case_review_v1`)
- ✅ **Notifications** — in-app alert gdy sprawa wymaga przejrzenia
- ✅ **Search** — fulltext dla spraw i pozycji towarowych
- ✅ **MCP AI tools** — 3 narzędzia dla asystenta AI
- ✅ **RBAC** — `customs_documents.view` / `customs_documents.manage`
- ✅ **Command Bus** — wszystkie zapisy przez komendy (undoable, auditable)
- ✅ **i18n** — EN/PL/ES/DE
- ✅ **10 integration test specs** (TC-CUSTDOC-001 do TC-CUSTDOC-010)

### Jak AI jest używane

| Rola | Technologia | Opis |
|------|-------------|------|
| **OCR** | Mistral OCR API | Ekstrakcja tekstu z PDF-ów celnych, confidence scoring |
| **RAG** | Własna implementacja | Historyczne decyzje HS organizacji jako retrieval context dla scoringu nowych pozycji |
| **Judging** | Deterministyczna logika | Cross-document consistency checks — porównanie pól między dokumentami |
| **Enrichment** | ISZTAR4 API | Pobieranie danych taryfowych TARIC dla top kandydata HS |
| **AI Assistant** | Open Mercato MCP | 3 narzędzia — lista spraw, szczegóły, wyszukiwanie po HS |

---

## Opinia o Open Mercato — doświadczenie z hackathonu

### TL;DR

Open Mercato jest **bardzo szybkie** do budowania modułów biznesowych. Masz gotowe DI, auth, RBAC, eventy, search, notyfikacje, MCP tools i dziesiąt innych rzeczy od razu. Ale wymaga **dyscypliny i znajomości konwencji** — inaczej AI generuje za dużo kodu i traci się kontrolę.

### Co działa świetnie

**Auto-discovery** — dodajesz plik `subscribers/cokolwiek.ts`, eksportujesz `metadata.event`, i subskrypcja działa. To samo z route handlers, workers, search configs, AI tools, notifications. Platforma sama to wykrywa i rejestruje.

**Prędkość scaffoldingu** — cały moduł `customs_documents` (entities, migracje, 14 route handlers, 2 strony UI, komendy, subskrybenci, eventy, search, AI tools, notyfikacje, workflow definition, i18n w 4 językach) powstał w ~2 dniach. W czystym Next.js to byłby tydzień.

**AGENTS.md w każdym module** — rewelacja przy pracy AI-assisted. Zamiast zgadywać konwencje, AI agent ma precyzyjne instrukcje co importować, jak pisać, jakie pułapki omijać. Jakość kodu od razu wysoka.

**clientBroadcast** — jedno pole w definicji eventu i UI dostaje real-time update przez SSE. Żadnego WebSocket, żadnego pollingu, zero konfiguracji.

**Workflows z USER_TASK** — zdefiniowanie human-in-the-loop jako formalnego workflow zajęło napisanie jednego pliku JSON. Trigger na event, krok USER_TASK z SLA, CALL_API do zatwierdzenia. Gotowe.

### Pułapki i lekcje

**Turbopack czyta z `dist/`** — gdy dodajesz nowy plik do paczki `@open-mercato/core`, Turbopack nie widzi go dopóki nie zbudujesz paczki. Błąd `Cannot resolve './lineItems.js'` kosztował godzinę. **Fix: zawsze `yarn build:packages` po nowym pliku.**

**Wolumen generowanego kodu** — AI chętnie generuje duże pliki. Processing pipeline skończył się na ~450 LOC bo łączy OCR, extraction, consistency i HS scoring w jednym miejscu. **Lesson: wymuszaj limit ~200 LOC i wyciągaj funkcje agresywnie.**

**Testy od początku** — platforma ma infrastrukturę dla testów integracyjnych i jednostkowych. Pisanie testów "później" to pułapka — logika ekstrakcji i scoring HS to idealne kandydaty na szybkie testy jednostkowe które łapią regresje.

### Flow pracy który rekomendujemy

```
1. Spec (choćby 10 linii) — co budujemy, jakie encje, jakie API
2. Plan Mode — architektura przed kodem, nie zaczynaj bez tego
3. Parallel agents — niezależne zadania równolegle (search + AI tools)
4. yarn build:packages po każdym nowym pliku źródłowym
5. Code review skill przed każdym commitem
6. Czysta historia gitowa — 3 commity zamiast 21
```

### Ocena platformy

| Kryterium | Ocena |
|-----------|-------|
| Szybkość bootstrapu modułu | ⭐⭐⭐⭐⭐ |
| Spójność konwencji | ⭐⭐⭐⭐⭐ |
| AGENTS.md jako AI-context | ⭐⭐⭐⭐⭐ |
| TypeScript + zod integration | ⭐⭐⭐⭐ |
| Dev experience (HMR w monorepo) | ⭐⭐⭐ |
| Krzywa uczenia (pierwsza godzina) | ⭐⭐⭐ |

Open Mercato sprawdziło się doskonale jako fundament dla szybkiego prototypowania z AI. Kluczem jest opanowanie konwencji i wyrobienie sobie własnego flow — potem budowanie idzie bardzo szybko.

---

*Zespół: ITRIX | Open Logistiko | Hackathon 2026-04*
