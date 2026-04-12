## Opinia o Open Mercato — doświadczenie z hackathonu

### TL;DR

Open Mercato jest **bardzo szybkie** do budowania modułów biznesowych. Masz gotowe DI, auth, RBAC, eventy, search, notyfikacje, MCP tools i dziesiąt innych rzeczy od razu. Ale wymaga **dyscypliny i znajomości konwencji** — inaczej AI generuje za dużo kodu i traci się kontrolę.

### Co działa świetnie

**Auto-discovery** — dodajesz plik `subscribers/cokolwiek.ts`, eksportujesz `metadata.event`, i subskrypcja działa. To samo z route handlers, workers, search configs, AI tools, notifications. Platforma sama to wykrywa i rejestruje.

**Prędkość scaffoldingu** — cały moduł `customs_documents` (entities, migracje, 14 route handlers, 2 strony UI, komendy, subskrybenci, eventy, search, AI tools, notyfikacje, i18n w 4 językach) powstał w ~2 dniach. W czystym Next.js to byłby tydzień.

**AGENTS.md w każdym module** — rewelacja przy pracy AI-assisted. Zamiast zgadywać konwencje, AI agent ma precyzyjne instrukcje co importować, jak pisać, jakie pułapki omijać. Jakość kodu od razu wysoka.

**clientBroadcast** — jedno pole w definicji eventu i UI dostaje real-time update przez SSE. Żadnego WebSocket, żadnego pollingu, zero konfiguracji.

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

*Zespół: ScaleOM | Open Logistiko | Hackathon 2026-04*
