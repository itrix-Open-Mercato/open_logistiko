# OCR Pipeline & Content-Based Document Classification

**Status**: Draft
**Date**: 2026-04-11
**Author**: AI-assisted
**Related**: [2026-04-10-open-logistiko-mvp-demo-scope.md](./2026-04-10-open-logistiko-mvp-demo-scope.md)

## TLDR

Two tightly coupled gaps in the current `customs_documents` pipeline block reliable processing of real-world agency documents:

1. **Scanned PDFs** — `markitdown` and `pdftotext` return empty text for image-based PDFs. Without OCR, `contentText` stays null, `status` becomes `needs_review`, and consistency checks and HS lookup never run.

2. **Non-standard filenames** — real agency documents use opaque names (`MBL_COPY_anon.pdf`, `invoice_packing_list_anon.pdf`) that the filename classifier cannot resolve. The user must manually set `kind` for every attachment, or processing treats them as `other` with no fallback.

This spec adds an OCR fallback to the text extraction pipeline and a content-based document-type classifier that activates when the filename pattern returns nothing.

---

## 1. Context — Real Agency Documents

Five customs agency document sets are in `ZADANIE/data/`:

| Agency | Files |
|--------|-------|
| 1 | `MBL_COPY_anon.pdf`, `invoice_packing_list_anon.pdf` |
| 2 | `bill_of_lading_anon.pdf`, `invoice_anon.pdf`, `packing_list_original_anon.pdf`, `packlist_anon.pdf`, `AIS_declaration_anon.pdf` |
| 3 | `bill_of_lading_allcargo_anon.pdf`, `customs_invoice_anon.pdf`, `AIS_declaration_2_anon.pdf` |
| 4 | `bill_of_lading_woco_anon.pdf`, `invoice_packing_woco_anon.pdf`, `AIS_declaration_3_anon.pdf` |
| 5 | `bill_of_lading_woco_anon (1).pdf`, `bill_of_lading_woco_anon (2).pdf`, `invoice_packing_woco_anon (2).pdf`, `AIS_declaration_3_anon (2).pdf` |

Problems observed:
- `MBL_COPY_anon.pdf` — "MBL" is not in `DOCUMENT_KIND_PATTERNS`; filename classifier returns `null`.
- `packlist_anon.pdf` — no word boundary around "pack" in "packlist"; filename classifier returns `null`.
- `invoice_packing_list_anon.pdf` — ambiguous; matches `invoice` first but also contains packing-list data.
- `AIS_declaration_*.pdf` — customs declarations; correctly unclassified, should stay `other`.
- Some documents may be scanned (no embedded text layer); `markitdown`/`pdftotext` return empty.

---

## 2. OCR Fallback

### 2.1 Strategy

Extend `extractAttachmentContent` in `packages/core/src/modules/attachments/lib/textExtraction.ts` with a third extraction tier that runs only when the first two tiers both return empty:

```
Tier 1: markitdown  (handles text PDFs, Word, Excel, rich formats)
Tier 2: pdftotext   (lightweight text PDF fallback)
Tier 3: OCR         (scanned / image-based PDFs)
```

### 2.2 OCR engine options

| Option | Pros | Cons |
|--------|------|------|
| **Tesseract** (local) | Free, no API calls, supports 100+ languages | Poor layout reconstruction for complex multi-column layouts |
| **Claude Vision API** | Excellent layout understanding, multi-language, structured output | Cost per page, requires API key, network latency |
| **pdftoppm + tesseract** | Free pipeline, CI-reproducible | Setup overhead, moderate accuracy |

**Recommended for MVP**: Claude Vision API via `packages/ai-assistant`. Wrap it in a `claudeOcrExtractor` function that:
1. Converts each PDF page to a PNG using `pdftoppm` (part of `poppler-utils`)
2. Sends each page image to Claude with a structured extraction prompt
3. Concatenates page text results
4. Falls back to tesseract if Claude API is unavailable

**For production / OSS-default**: Tesseract with `pdftoppm`. Add Claude Vision as an opt-in via `ATTACHMENTS_OCR_ENGINE=claude` env variable.

### 2.3 Implementation

**File**: `packages/core/src/modules/attachments/lib/textExtraction.ts`

Add after the `pdftotext` block:

```typescript
// Tier 3: OCR for scanned / image-based PDFs
if (isPdf) {
  const ocrEngine = process.env.ATTACHMENTS_OCR_ENGINE ?? 'tesseract'
  if (ocrEngine === 'claude') {
    return await extractWithClaudeVision(filePath)
  }
  return await extractWithTesseract(filePath)
}
```

**`extractWithTesseract(filePath)`**:
1. `pdftoppm -r 300 -png {filePath} /tmp/ocr-{uuid}` → page PNGs
2. For each PNG: `tesseract {png} stdout -l eng+pol+chi_sim`
3. Join pages with `\n\n---PAGE---\n\n`
4. Clean up temp files

**`extractWithClaudeVision(filePath)`**:
1. `pdftoppm -r 150 -png {filePath} /tmp/ocr-{uuid}` → page PNGs (lower DPI for cost)
2. Send each page to `claude-haiku-4-5` vision with prompt:
   ```
   Extract all text from this customs document page exactly as written.
   Preserve structure: labels, values, tables. Output plain text only.
   ```
3. Join pages
4. Clean up

### 2.4 Env variable contract

| Variable | Values | Default | Effect |
|----------|--------|---------|--------|
| `ATTACHMENTS_OCR_ENGINE` | `tesseract`, `claude`, `disabled` | `tesseract` | Selects OCR engine for tier 3 |
| `ATTACHMENTS_OCR_MAX_PAGES` | integer | `10` | Max pages to OCR per document |

When `disabled`, tier 3 is skipped (preserves existing behavior).

---

## 3. Content-Based Document Type Classification

### 3.1 Function

Add `classifyCustomsDocumentContent(content: string): CustomsBatchDocumentKind | null` to
`packages/core/src/modules/customs_documents/lib/batchDocuments.ts`.

**Algorithm**: keyword scoring with minimum threshold.

```typescript
const CONTENT_KIND_SCORING: Array<{
  kind: CustomsBatchDocumentKind
  anchor: RegExp[]    // each match: +3 pts (high-signal keywords)
  signal: RegExp[]    // each match: +1 pt  (supporting evidence)
}> = [
  {
    kind: 'bill_of_lading',
    anchor: [
      /bill of lading/i,
      /\bb\/l\b/i,
      /\bbl\s*no\b/i,
      /master\s+bill/i,
      /\bmbl\b/i,
      /ocean\s+(?:bill|transport)/i,
    ],
    signal: [
      /port of (?:loading|discharge)/i,
      /notify party/i,
      /carrier/i,
      /vessel/i,
      /shipper/i,
    ],
  },
  {
    kind: 'commercial_invoice',
    anchor: [
      /commercial\s+invoice/i,
      /invoice\s+no[.:\s]/i,
      /invoice\s+date/i,
      /faktura\s+handlowa/i,
    ],
    signal: [
      /unit\s+price/i,
      /total\s+amount/i,
      /payment\s+terms/i,
      /incoterms/i,
      /seller/i,
      /buyer/i,
    ],
  },
  {
    kind: 'packing_list',
    anchor: [
      /packing\s+list/i,
      /packing\s+no/i,
      /lista\s+pakowania/i,
    ],
    signal: [
      /net\s+weight/i,
      /gross\s+weight/i,
      /carton/i,
      /package/i,
      /dimensions/i,
    ],
  },
]

export function classifyCustomsDocumentContent(content: string): CustomsBatchDocumentKind | null {
  const scores: Record<CustomsBatchDocumentKind, number> = {
    bill_of_lading: 0,
    commercial_invoice: 0,
    packing_list: 0,
  }

  for (const { kind, anchor, signal } of CONTENT_KIND_SCORING) {
    for (const pattern of anchor) {
      if (pattern.test(content)) scores[kind] += 3
    }
    for (const pattern of signal) {
      if (pattern.test(content)) scores[kind] += 1
    }
  }

  const [best, second] = Object.entries(scores).sort((a, b) => b[1] - a[1])
  if (!best || best[1] < 3) return null        // need at least one anchor match
  if (second && best[1] - second[1] < 2) {     // ambiguous: two types almost tied
    // prefer commercial_invoice over packing_list for combined docs
    if (best[0] === 'packing_list' && scores.commercial_invoice >= 3) {
      return 'commercial_invoice'
    }
  }
  return best[0] as CustomsBatchDocumentKind
}
```

### 3.2 Auto-classify 'other' on attach

Update `commands/documents.ts` — after extracting `contentText`, resolve kind:

```typescript
let resolvedKind = item.kind
if (resolvedKind === 'other' && contentText) {
  const detected = classifyCustomsDocumentContent(contentText)
  if (detected) resolvedKind = detected
}
```

Store `resolvedKind` (not `item.kind`) in the entity. This means uploading with `kind: 'other'` becomes an "auto-detect" mode — safe backward-compatible change since `other` was previously a no-op.

### 3.3 Frontend batch upload — fallback hint

Extend `groupCustomsDocumentFiles` to accept optional content hints. When filename returns `null` and a content hint is available, use `classifyCustomsDocumentContent` as fallback. This requires the batch upload component to pass extracted text for preview — deferred to a later phase since the backend auto-classification covers the API path.

---

## 4. E2E Tests — Real Agency Documents

### 4.1 Fixture helper

Add `uploadRealPdfDocumentFixture` to `customsDocumentsFixtures.ts`:

```typescript
export async function uploadRealPdfDocumentFixture(
  request: APIRequestContext,
  token: string,
  caseId: string,
  filePath: string,
): Promise<string> {
  const fileName = path.basename(filePath)
  const buffer = readFileSync(filePath)
  const attachment = await uploadAttachmentFixture(request, token, {
    entityId: 'customs_documents.case',
    recordId: caseId,
    fileName,
    mimeType: 'application/pdf',
    buffer,
    tags: ['qa', 'customs_documents', 'real_agency'],
  })
  return attachment.id
}
```

When the attachment is uploaded as real binary, `ensureAttachmentContent` will run the full extraction pipeline (markitdown → pdftotext → OCR tier) during processing.

### 4.2 TC-CUSTDOC-008 — Real Agency Documents Smoke Test

Create `TC-CUSTDOC-008-real-agency-documents.spec.ts`:

**Per-agency test structure**:
1. Create case
2. Upload real PDFs with `kind: 'other'` (auto-detect mode)
3. POST `/process`
4. Assert:
   - `documentCount ≥ 1`
   - `parsedDocumentCount ≥ 1` (at least one document had extractable text)
   - `lineItems.length ≥ 1` (at least one product found)
   - No document has `status: failed`
5. For agencies with known B/L + invoice + packing list: assert that at least one `gross_weight_kg` consistency check ran (status is `pass`, `warning`, or `fail` — not `missing_source`)
6. Assert at least one HS candidate was returned for the first line item

**Agencies to test**: 1 (2 docs), 2 (3 docs), 3 (2 docs), 4 (2 docs) — skip AIS declaration files in each set.

**Handling agency 5**: Two B/Ls present — test that the system picks one or reports a `warning` rather than crashing.

### 4.3 Test data path convention

Tests should resolve document paths relative to the repo root via an env variable or a helper constant:

```typescript
const ZADANIE_DATA_DIR = path.resolve(process.cwd(), 'ZADANIE/data')
function agencyDocPath(agencyNum: number, fileName: string): string {
  return path.join(ZADANIE_DATA_DIR, `agencja celna ${agencyNum}`, fileName)
}
```

Tests skip with `test.skip(condition, reason)` when the file does not exist — this prevents CI failures in environments where ZADANIE data is not checked in.

---

## 5. Unit Tests

### `batchDocuments.test.ts` additions

```typescript
describe('classifyCustomsDocumentContent', () => {
  it('classifies a Bill of Lading by anchor keywords', () => {
    const content = 'BILL OF LADING\nPort of Loading: SHANGHAI\nPort of Discharge: GDANSK\nShipper: Seller Co'
    expect(classifyCustomsDocumentContent(content)).toBe('bill_of_lading')
  })
  it('classifies an MBL by MBL anchor', () => {
    const content = 'MBL COPY\nMaster Bill of Lading\nNotify Party: ABC Logistics'
    expect(classifyCustomsDocumentContent(content)).toBe('bill_of_lading')
  })
  it('classifies a commercial invoice', () => {
    const content = 'COMMERCIAL INVOICE\nInvoice No: INV-001\nInvoice Date: 2026-01-01\nUnit Price: USD 500'
    expect(classifyCustomsDocumentContent(content)).toBe('commercial_invoice')
  })
  it('classifies a packing list', () => {
    const content = 'PACKING LIST\nNet Weight: 500 kg\nGross Weight: 520 kg\nCartons: 10'
    expect(classifyCustomsDocumentContent(content)).toBe('packing_list')
  })
  it('prefers commercial_invoice for combined invoice+packing list docs', () => {
    const content = 'COMMERCIAL INVOICE & PACKING LIST\nInvoice No: INV-002\nNet Weight: 200 kg\nGross Weight: 210 kg\nCartons: 5'
    expect(classifyCustomsDocumentContent(content)).toBe('commercial_invoice')
  })
  it('returns null for AIS declarations (no anchor)', () => {
    const content = 'AIS DECLARATION\nCUSTOMS ENTRY FORM\nImporter Reference: AIS-20260101'
    expect(classifyCustomsDocumentContent(content)).toBeNull()
  })
  it('returns null for unclassifiable content', () => {
    expect(classifyCustomsDocumentContent('warehouse receipt nothing here')).toBeNull()
  })
})
```

---

## 6. Dependency Requirements

| Dependency | Used by | Notes |
|------------|---------|-------|
| `poppler-utils` (system) | `pdftoppm` for OCR pre-processing | Already installed where `pdftotext` is available |
| `tesseract-ocr` (system) + `tesseract-ocr-pol` + `tesseract-ocr-chi-sim` | Tier-3 default | Standard apt/brew install |
| Claude API | `extractWithClaudeVision` | Opt-in; uses existing `ANTHROPIC_API_KEY` |

For CI: add `tesseract-ocr tesseract-ocr-pol tesseract-ocr-chi-sim` to the ephemeral Docker image.

---

## 7. Phases

| Phase | Deliverable | Files |
|-------|-------------|-------|
| **P1** | Content classifier + attach auto-detect | `batchDocuments.ts`, `commands/documents.ts`, unit tests |
| **P2** | Tesseract OCR tier in `extractAttachmentContent` | `textExtraction.ts`, Docker image update |
| **P3** | Claude Vision OCR (opt-in) | `textExtraction.ts`, new `claudeOcrExtractor.ts` |
| **P4** | TC-CUSTDOC-008 real agency e2e tests | `TC-CUSTDOC-008-*.spec.ts`, fixture helpers |

P1 is standalone and has no new system dependencies — it can ship immediately.
P2 requires `tesseract` in the runtime environment.
P3 requires Claude API access.
P4 depends on P1 + P2.

---

## 8. Migration & Backward Compatibility

- `classifyCustomsDocumentContent` is a pure new export — additive.
- The auto-classify-on-`other` behavior in `attachDocumentsCommand` is backward compatible: previously `kind: 'other'` stored `other` unchanged. After this change it may upgrade to a specific kind. Callers that intentionally want `other` should migrate to an explicit `kind` value — but since `other` means "unknown", this upgrade is always safe.
- `extractAttachmentContent` with OCR is additive — new tier runs only when earlier tiers return empty.
- No database schema changes required (kind column already accepts `other` and the three standard values).

---

## Changelog

### 2026-04-11
- Initial draft covering OCR pipeline (Tesseract + Claude Vision), content classifier, auto-detect on attach, and TC-CUSTDOC-008 test structure.
