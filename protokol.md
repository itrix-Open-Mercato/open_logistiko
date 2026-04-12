# Protokół realizacji — Open Logistiko

**Hackathon:** Open Mercato AI Hackathon 2026  
**Zespół:** ITRIX  
**Data:** 2026-04-12  
**Repozytorium:** https://github.com/itrix-Open-Mercato/open_logistiko  
**Branch:** `feat/open_logistiko`

---

## 1. Cel projektu

Automatyzacja procesu klasyfikacji celnej dokumentów handlowych (B/L, faktury, packing listy) z wykorzystaniem OCR, ekstrakcji danych i scoringu kodów HS. System wspomaga agentów celnych — AI sugeruje, człowiek decyduje.

---

## 2. Zbudowane komponenty

### 2.1 Moduł `document_parser` (~620 LOC)

| Plik | Opis |
|------|------|
| `lib/mistral-ocr.ts` | Klient Mistral OCR API z retry i exponential backoff (oficjalne `@mistralai/mistralai` SDK) |
| `lib/pipeline.ts` | Orkiestrator OCR: wywołanie API, ocena jakości (`assessOcrConfidence`), detekcja języka |
| `di.ts` | Rejestracja `documentParserService` w kontenerze Awilix |
| `setup.ts` | Konfiguracja modułu |

**Ocena jakości OCR (`assessOcrConfidence`):**
- Sprawdza stosunek czytelnych znaków do ogólnej długości tekstu
- Penalizuje nadmiar wykrzykników, znaków zapytania, znaków specjalnych (artefakty skanowania)
- Wynik 0–100; próg 60 = wymaga ręcznej weryfikacji
- Detektor języka: EN/PL/ZH na podstawie character n-grams

### 2.2 Moduł `customs_documents` (~8600 LOC)

#### Encje bazodanowe (MikroORM, PostgreSQL)

| Encja | Tabela | Opis |
|-------|--------|------|
| `CustomsCase` | `customs_cases` | Sprawa celna (status, reference, organizacja) |
| `CustomsDocument` | `customs_documents` | Dokument w sprawie (kind, status, contentText, extractedFieldsJson) |
| `CustomsLineItem` | `customs_line_items` | Pozycja towarowa (opis, waga, ilość, invoiceHsCode) |
| `CustomsHsCandidate` | `customs_hs_candidates` | Kandydat HS z wyjaśnieniem i źródłami (score, sourceBreakdownJson) |
| `CustomsHsDecision` | `customs_hs_decisions` | Podjęta decyzja HS (selectedHsCode, confidenceScore, notes) |
| `CustomsConsistencyCheck` | `customs_consistency_checks` | Wynik sprawdzenia spójności (field, valueA, valueB, status, message) |
| `CustomsHsMeasureCache` | `customs_hs_measure_cache` | Cache wyników ISZTAR4 (hsCode, date, language, summaryJson) |

#### API (14 endpointów, pełne OpenAPI)

```
POST /api/customs_documents/cases                     utwórz sprawę
GET  /api/customs_documents/cases                     lista z paginacją i filtrowaniem
GET  /api/customs_documents/cases/:id                 szczegóły sprawy
POST /api/customs_documents/cases/:id/documents       załącz dokumenty
GET  /api/customs_documents/cases/:id/documents       lista dokumentów w sprawie
POST /api/customs_documents/cases/:id/process         uruchom OCR + klasyfikację
GET  /api/customs_documents/cases/:id/consistency     wyniki sprawdzeń spójności
GET  /api/customs_documents/cases/:id/line-items      pozycje towarowe
POST /api/customs_documents/cases/:id/line-items      dodaj pozycję ręcznie
POST /api/customs_documents/cases/:id/approve         zatwierdź sprawę
GET  /api/customs_documents/line-items/:id/candidates kandydaci HS dla pozycji
POST /api/customs_documents/line-items/:id/select-hs  wybierz kod HS
GET  /api/customs_documents/cases/:id/export          eksport CSV
GET  /api/customs_documents/reference/isztar4/enrich  dane taryfowe TARIC (live)
```

#### Pipeline przetwarzania (`commands/processing.ts`)

```
1. Dla każdego dokumentu:
   a. Brak contentText → wywołaj DocumentParserService (Mistral OCR)
   b. Ocena jakości OCR (assessOcrConfidence)
   c. Ekstrakcja pól celnych (extractCustomsFields)
   d. Status: 'parsed' | 'needs_review'

2. Sprawdzenia spójności (buildConsistencyChecks):
   - Waga brutto: BL vs faktura (tolerancja ±5%)
   - Waga netto: BL vs packing list
   - Ilość: faktura vs packing list
   - Numer kontenera: BL vs packing list
   - Sprawdzenie OCR quality (odrębny check dla każdego dokumentu poniżej progu)

3. Scoring HS (buildHsCandidateDrafts):
   - Fulltext search po opisach TARIC (ISZTAR4 API)
   - Boost gdy faktura zawiera już kod HS (+30 pkt)
   - RAG-like retrieval: historyczne decyzje tej organizacji
     (token overlap TF-IDF na opisie towaru)
   - Wynik finalny: weighted sum, top 5 kandydatów

4. Enrychment top kandydata: fetchIsztar4Measures → CustomsHsMeasureCache

5. Emit eventów (SSE → przeglądarka odświeża się automatycznie):
   - customs_documents.document.parsed
   - customs_documents.case.consistency_checked
   - customs_documents.line_item.candidates_retrieved
```

#### Frontend (2 strony)

| Strona | Ścieżka | Opis |
|--------|---------|------|
| Lista spraw | `/backend/customs-documents` | DataTable z filtrowaniem, paginacją, statusem |
| Szczegóły sprawy | `/backend/customs-documents/[id]` | Upload, procesowanie, wyniki OCR, consistency checks, line items, kandydaci HS, zatwierdzenie |

Real-time UX: 4× `useAppEvent` hooks na stronie szczegółów — każdy event SSE automatycznie odświeża dane bez pollingu.

---

## 3. Integracja z platformą Open Mercato

| Feature | Status | Szczegóły |
|---------|--------|-----------|
| **Command Bus** | ✅ | Wszystkie zapisy (process, add-line-item, select-hs, approve) przez `registerCommand` |
| **Events** | ✅ | `createModuleEvents` — 6 typów eventów, wszystkie z `clientBroadcast: true` |
| **DOM Event Bridge (SSE)** | ✅ | `useAppEvent` na stronie szczegółów — zero pollingu |
| **Notifications** | ✅ | Powiadomienie gdy sprawa wymaga przeglądu (`review_required`) |
| **Search** | ✅ | Fulltext dla `customs_case` i `customs_line_item` (priorytety 6 i 5) |
| **MCP AI Tools** | ✅ | 3 narzędzia dla asystenta AI (`list_cases`, `get_case`, `search_by_hs`) |
| **RBAC** | ✅ | `customs_documents.view` / `customs_documents.manage` |
| **i18n** | ✅ | EN / PL / ES / DE (173 klucze) |
| **OpenAPI** | ✅ | Pełna dokumentacja wszystkich 14 endpointów |
| **MikroORM migrations** | ✅ | Auto-generowane, aplikowane przez `yarn db:migrate` |

---

## 4. Użycie AI

| Rola | Technologia | Implementacja |
|------|-------------|---------------|
| **OCR** | Mistral OCR API | `document_parser/lib/mistral-ocr.ts` — ekstrakcja tekstu z PDF, confidence scoring, retry backoff |
| **OCR Quality Judging** | Deterministyczna logika | `assessOcrConfidence` — heurystyki na wynikowym tekście, flagi do ręcznej weryfikacji |
| **RAG** | Własna implementacja | `lib/hsCandidates.ts` — historyczne decyzje HS organizacji jako retrieval context (TF-IDF token overlap) |
| **TARIC Lookup** | ISZTAR4 REST API | `lib/isztar4.ts` — fulltext search po opisach taryfowych z cacheowaniem |
| **Consistency Judging** | Deterministyczna logika | `lib/extraction.ts` — cross-document comparison bez LLM |
| **AI Assistant** | Open Mercato MCP | `ai-tools.ts` — 3 narzędzia dla AI chat (lista spraw, szczegóły, wyszukiwanie HS) |

---

## 5. Testy

| Specyfikacja | Plik | Zakres |
|-------------|------|--------|
| TC-CUSTDOC-001 | `__integration__/TC-CUSTDOC-001-case-lifecycle.spec.ts` | CRUD sprawy, pełny lifecycle |
| TC-CUSTDOC-002 | `__integration__/TC-CUSTDOC-002-document-attachment.spec.ts` | Załączanie dokumentów |
| TC-CUSTDOC-003 | `__integration__/TC-CUSTDOC-003-consistency-checks.spec.ts` | Sprawdzenia spójności |
| TC-CUSTDOC-004 | `__integration__/TC-CUSTDOC-004-hs-scoring.spec.ts` | Scoring HS i selekcja |
| TC-CUSTDOC-005 | `__integration__/TC-CUSTDOC-005-batch-folder-ui.spec.ts` | Batch upload UI |
| TC-CUSTDOC-006 | `__integration__/TC-CUSTDOC-006-export.spec.ts` | Eksport CSV |
| TC-CUSTDOC-007 | `__integration__/TC-CUSTDOC-007-rbac.spec.ts` | RBAC — view vs manage |
| TC-CUSTDOC-008 | `__integration__/TC-CUSTDOC-008-ocr-pipeline-api.spec.ts` | OCR pipeline (API) |
| TC-CUSTDOC-009 | `__integration__/TC-CUSTDOC-009-ocr-pipeline-ui.spec.ts` | OCR pipeline (UI) |
| TC-CUSTDOC-010 | `__integration__/TC-CUSTDOC-010-ocr-ui-screenshots.spec.ts` | Screenshot regression |

---

## 6. Flow pracy (rekomendowany)

```
1. spec/zadanie.md — 10–20 linii, encje, API, kluczowe przypadki
2. Plan Mode — architektura przed kodem, identyfikacja pułapek
3. Równoległe agenty dla niezależnych zadań (search + AI tools + events)
4. yarn build:packages po każdym nowym pliku źródłowym
5. /code-review przed każdym commitem
6. yarn i18n:check-sync --fix po zmianach i18n
7. Czysta historia gitowa — thematic commits, nie "WIP" dump
```

---

## 7. Struktura commitów

```
feat(document-parser): add document_parser module with Mistral OCR
feat(document-parser): migrate Mistral OCR to official SDK with retry backoff
feat(document-parser): OCR confidence scoring and human-in-loop review flagging
feat(customs-documents): customs classification engine — full module
feat(customs-documents): platform integration — events, search, notifications, MCP, i18n
```

---

## 8. Instrukcja uruchomienia

```bash
# 1. Zależności
yarn install

# 2. Zmienne środowiskowe
cp .env.example .env
# Ustaw: MISTRAL_API_KEY, DATABASE_URL, ...

# 3. Migracje
yarn db:migrate

# 4. Budowanie paczek
yarn build:packages

# 5. Dev server
yarn dev
```

Moduł `customs_documents` jest aktywny automatycznie — widoczny w menu bocznym po zalogowaniu (wymagana rola z `customs_documents.view`).

---

*Zespół ITRIX | Open Logistiko | Hackathon 2026-04*
