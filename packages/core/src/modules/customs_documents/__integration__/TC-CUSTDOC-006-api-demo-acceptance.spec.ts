import { expect, test } from '@playwright/test'
import { apiRequest, getAuthToken } from '@open-mercato/core/helpers/integration/api'
import { expectId, readJsonSafe } from '@open-mercato/core/helpers/integration/generalFixtures'
import {
  DEMO_ISZTAR4_DATE,
  attachCustomsDocumentsFixture,
  createChineseTyresDemoDocuments,
  createCustomsCaseFixture,
  createOpenLogistikoSitrakDemoDocuments,
  deleteCustomsDemoFixture,
  readCustomsDocumentExtractionsFixture,
  type CandidateListResponse,
  type HsDecisionResponse,
  type Isztar4EnrichResponse,
  type LineItemListResponse,
  type ProcessCaseResponse,
} from '@open-mercato/core/helpers/integration/customsDocumentsFixtures'

function expectString(value: unknown, message: string): string {
  expect(typeof value, message).toBe('string')
  return value as string
}

function expectCandidate(body: CandidateListResponse | null | undefined, hsCode: string) {
  const candidate = body?.items?.find((item) => item.hsCode === hsCode)
  expect(candidate, `Candidate list should include ${hsCode}`).toBeTruthy()
  return candidate
}

/**
 * TC-CUSTDOC-006: Customs Documents API demo acceptance coverage
 * Covers: structured extraction JSON, multi-product invoice line items, language normalization, ISZTAR4 enrichment,
 * HS selection, CSV export, and history-based candidate reuse.
 */
test.describe('TC-CUSTDOC-006: Customs Documents API demo acceptance coverage', () => {
  test('should cover the full API acceptance path for parsing, HS enrichment, export, and history', async ({ request }) => {
    test.slow()

    let token: string | null = null
    let firstCaseId: string | null = null
    let secondCaseId: string | null = null
    let chineseCaseId: string | null = null
    const firstAttachmentIds: string[] = []
    const secondAttachmentIds: string[] = []
    const chineseAttachmentIds: string[] = []

    try {
      token = await getAuthToken(request, 'superadmin')

      firstCaseId = await createCustomsCaseFixture(request, token, { reference: `QA-CUSTDOC-API-SET2-${Date.now()}` })
      firstAttachmentIds.push(...await attachCustomsDocumentsFixture(request, token, firstCaseId, createOpenLogistikoSitrakDemoDocuments()))

      const processResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${firstCaseId}/process`, { token })
      expect(processResponse.status(), 'POST /api/customs_documents/cases/:id/process should return 200').toBe(200)
      const processBody = await readJsonSafe<ProcessCaseResponse>(processResponse)
      expect(processBody?.documentCount, 'Processing should see B/L, commercial invoice, and packing list').toBe(3)
      expect(processBody?.parsedDocumentCount, 'Processing should parse all attached documents').toBe(3)
      expect(processBody?.lineItems?.map((item) => item.description), 'Processing should create invoice product line items').toEqual([
        'SITRAK C7H 4x2 TRACTOR',
        'SITRAK C7H 6x4 GRAIN CHASSIS',
      ])

      const extractions = await readCustomsDocumentExtractionsFixture(firstCaseId)
      const invoiceExtraction = extractions.find((item) => item.kind === 'commercial_invoice')?.extractedFieldsJson
      expect(invoiceExtraction?.productDescription, 'Extraction JSON should persist the joined product description').toBe('SITRAK C7H 4x2 TRACTOR; SITRAK C7H 6x4 GRAIN CHASSIS')
      expect(invoiceExtraction?.productDescriptions, 'Extraction JSON should persist individual invoice product descriptions').toEqual([
        'SITRAK C7H 4x2 TRACTOR',
        'SITRAK C7H 6x4 GRAIN CHASSIS',
      ])

      const grossWeightCheck = processBody?.consistencyChecks?.find((check) => check.field === 'gross_weight_kg')
      expect(grossWeightCheck?.status, 'Consistency checks should visibly compare document values').toBe('pass')
      expect(grossWeightCheck?.valueA, 'B/L gross weight should be visible').toBe('17800 kg')
      expect(grossWeightCheck?.valueB, 'Packing list gross weight should be visible').toBe('17800 kg')

      const lineItemsResponse = await apiRequest(request, 'GET', `/api/customs_documents/cases/${firstCaseId}/line-items`, { token })
      expect(lineItemsResponse.status(), 'GET /api/customs_documents/cases/:id/line-items should return 200').toBe(200)
      const lineItemsBody = await readJsonSafe<LineItemListResponse>(lineItemsResponse)
      expect(lineItemsBody?.items?.map((item) => item.description), 'Line item API should expose products from the invoice').toEqual([
        'SITRAK C7H 4x2 TRACTOR',
        'SITRAK C7H 6x4 GRAIN CHASSIS',
      ])

      const tractorLineItemId = expectId(lineItemsBody?.items?.[0]?.id, 'First product should have a line item id')
      const candidatesResponse = await apiRequest(request, 'GET', `/api/customs_documents/line-items/${tractorLineItemId}/candidates`, { token })
      expect(candidatesResponse.status(), 'GET /api/customs_documents/line-items/:id/candidates should return 200').toBe(200)
      const candidatesBody = await readJsonSafe<CandidateListResponse>(candidatesResponse)
      const tractorCandidate = expectCandidate(candidatesBody, '8701211000')
      const tractorCandidateId = expectId(tractorCandidate?.id, 'Candidate should include id')
      expect(tractorCandidate?.description, 'Candidate should expose an ISZTAR4-ready HS description').toContain('New road tractors')
      expect(Number.parseFloat(expectString(tractorCandidate?.score, 'Candidate should expose confidence score')), 'Candidate confidence score should be useful for review').toBeGreaterThanOrEqual(1)
      expect(tractorCandidate?.sourceBreakdown?.detectedLanguage, 'Candidate source should expose detected language').toBe('en')
      expect(tractorCandidate?.sourceBreakdown?.translatedGoodsDescription, 'Candidate source should expose normalized description').toBe('SITRAK C7H 4x2 TRACTOR')

      const enrichResponse = await apiRequest(request, 'POST', '/api/customs_documents/reference/isztar4/enrich', {
        token,
        data: {
          hsCode: '8701211000',
          date: DEMO_ISZTAR4_DATE,
          language: 'PL',
          forceLive: true,
        },
      })
      expect([200, 502], 'Live ISZTAR4 route should return data or a structured upstream failure').toContain(enrichResponse.status())
      const enrichBody = await readJsonSafe<Isztar4EnrichResponse>(enrichResponse)
      expect(enrichBody?.hsCode, 'ISZTAR4 response should echo the selected code').toBe('8701211000')
      expect(['live', 'cached', 'error'], 'ISZTAR4 response should expose source state').toContain(enrichBody?.source)

      const decisionResponse = await apiRequest(request, 'POST', `/api/customs_documents/line-items/${tractorLineItemId}/select-hs`, {
        token,
        data: {
          candidateId: tractorCandidateId,
          note: 'QA API acceptance selection',
        },
      })
      expect(decisionResponse.status(), 'POST /api/customs_documents/line-items/:id/select-hs should return 201').toBe(201)
      const decisionBody = await readJsonSafe<HsDecisionResponse>(decisionResponse)
      expect(decisionBody?.selectedHsCode, 'HS decision should store the selected code').toBe('8701211000')
      expect(['low', 'medium', 'high'], 'HS decision should store a confidence band').toContain(decisionBody?.confidenceBand)

      const exportResponse = await apiRequest(request, 'GET', `/api/customs_documents/cases/${firstCaseId}/export`, { token })
      expect(exportResponse.status(), 'GET /api/customs_documents/cases/:id/export should return 200').toBe(200)
      expect(exportResponse.headers()['content-type'], 'Export should be CSV').toContain('text/csv')
      const exportCsv = await exportResponse.text()
      expect(exportCsv.charCodeAt(0), 'WinSAD export should include UTF-8 BOM for Excel-friendly opening').toBe(0xFEFF)
      expect(exportCsv, 'Export should include WinSAD-ready HS columns').toContain('"Kod HS/CN wybrany"')
      expect(exportCsv, 'Export should include a review marker column').toContain('"Wymaga weryfikacji"')
      expect(exportCsv, 'Export should include the selected HS decision').toContain('"8701211000"')
      expect(exportCsv, 'Export should include the invoice line item description').toContain('"SITRAK C7H 4x2 TRACTOR"')

      const technicalExportResponse = await apiRequest(request, 'GET', `/api/customs_documents/cases/${firstCaseId}/export?format=technical`, { token })
      expect(technicalExportResponse.status(), 'GET /api/customs_documents/cases/:id/export?format=technical should return 200').toBe(200)
      const technicalExportCsv = await technicalExportResponse.text()
      expect(technicalExportCsv, 'Technical export should preserve machine-oriented columns').toContain('"selected_hs_code"')

      secondCaseId = await createCustomsCaseFixture(request, token, { reference: `QA-CUSTDOC-HISTORY-${Date.now()}` })
      secondAttachmentIds.push(...await attachCustomsDocumentsFixture(request, token, secondCaseId, createOpenLogistikoSitrakDemoDocuments()))
      const secondProcessResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${secondCaseId}/process`, { token })
      expect(secondProcessResponse.status(), 'Processing a similar later case should return 200').toBe(200)
      const secondProcessBody = await readJsonSafe<ProcessCaseResponse>(secondProcessResponse)
      const secondLineItemId = expectId(secondProcessBody?.lineItems?.[0]?.id, 'Second case should have a comparable line item')
      const historyCandidatesResponse = await apiRequest(request, 'GET', `/api/customs_documents/line-items/${secondLineItemId}/candidates`, { token })
      const historyCandidatesBody = await readJsonSafe<CandidateListResponse>(historyCandidatesResponse)
      const historyCandidate = expectCandidate(historyCandidatesBody, '8701211000')
      expect(historyCandidate?.sourceBreakdown?.historyMatch, 'Similar goods should surface previous HS decisions as history').toBe(true)

      chineseCaseId = await createCustomsCaseFixture(request, token, { reference: `QA-CUSTDOC-ZH-${Date.now()}` })
      chineseAttachmentIds.push(...await attachCustomsDocumentsFixture(request, token, chineseCaseId, createChineseTyresDemoDocuments()))
      const chineseProcessResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${chineseCaseId}/process`, { token })
      expect(chineseProcessResponse.status(), 'Processing a Chinese-description invoice should return 200').toBe(200)
      const chineseProcessBody = await readJsonSafe<ProcessCaseResponse>(chineseProcessResponse)
      const chineseLineItemId = expectId(chineseProcessBody?.lineItems?.[0]?.id, 'Chinese-description invoice should create a line item')
      const chineseCandidatesResponse = await apiRequest(request, 'GET', `/api/customs_documents/line-items/${chineseLineItemId}/candidates`, { token })
      const chineseCandidatesBody = await readJsonSafe<CandidateListResponse>(chineseCandidatesResponse)
      const chineseCandidate = expectCandidate(chineseCandidatesBody, '4011800000')
      expect(['zh', 'mixed'], 'Chinese invoice should expose detected language before HS lookup').toContain(chineseCandidate?.sourceBreakdown?.detectedLanguage)
      expect(String(chineseCandidate?.sourceBreakdown?.translatedGoodsDescription ?? ''), 'Chinese invoice should expose translated goods description before HS lookup').toContain('construction tyres')
    } finally {
      await deleteCustomsDemoFixture(request, token, chineseCaseId, chineseAttachmentIds)
      await deleteCustomsDemoFixture(request, token, secondCaseId, secondAttachmentIds)
      await deleteCustomsDemoFixture(request, token, firstCaseId, firstAttachmentIds)
    }
  })
})
