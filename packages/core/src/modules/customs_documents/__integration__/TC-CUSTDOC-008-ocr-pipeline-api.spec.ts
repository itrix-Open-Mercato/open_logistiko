import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
import { apiRequest, getAuthToken } from '@open-mercato/core/helpers/integration/api'
import { expectId, readJsonSafe } from '@open-mercato/core/helpers/integration/generalFixtures'
import {
  attachCustomsDocumentsFixture,
  createCustomsCaseFixture,
  createTyresDemoDocuments,
  deleteCustomsDemoFixture,
  setAttachmentContentFixture,
  type ProcessCaseResponse,
} from '@open-mercato/core/helpers/integration/customsDocumentsFixtures'
import { uploadAttachmentFixture } from '@open-mercato/core/helpers/integration/attachmentsFixtures'

const ZADANIE_DIR = path.join(__dirname, '../../../../../..', 'ZADANIE/data')

type AttachDocumentsResponse = {
  ids?: unknown[]
  items?: Array<{ id?: unknown; kind?: unknown; hasContent?: unknown; status?: unknown }>
}

/**
 * TC-CUSTDOC-008: OCR pipeline API coverage
 * Covers: OCR extraction via real PDF attach, OCR quality flag on broken text,
 * kind auto-detection for 'other', and absence of OCR quality flag for clean text.
 */
test.describe('TC-CUSTDOC-008: OCR pipeline API coverage', () => {
  test('should extract text from a real PDF and auto-detect its document kind', async ({ request }) => {
    test.slow()
    test.skip(!process.env.MISTRAL_API_KEY, 'Requires MISTRAL_API_KEY')

    let token: string | null = null
    let caseId: string | null = null
    const attachmentIds: string[] = []

    try {
      token = await getAuthToken(request, 'superadmin')
      caseId = await createCustomsCaseFixture(request, token, { reference: `QA-CUSTDOC-OCR-BL-${Date.now()}` })

      const pdfBuffer = readFileSync(path.join(ZADANIE_DIR, 'agencja celna 2/bill_of_lading_anon.pdf'))
      const attachment = await uploadAttachmentFixture(request, token, {
        entityId: 'customs_documents.case',
        recordId: caseId,
        fileName: 'bill_of_lading_anon.pdf',
        mimeType: 'application/pdf',
        buffer: pdfBuffer,
        tags: ['qa', 'customs_documents'],
      })
      attachmentIds.push(attachment.id)

      const attachResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${caseId}/documents`, {
        token,
        data: { documents: [{ attachmentId: attachment.id, kind: 'other' }] },
      })
      expect(attachResponse.status(), 'POST /api/customs_documents/cases/:id/documents should return 201').toBe(201)
      const attachBody = await readJsonSafe<AttachDocumentsResponse>(attachResponse)
      expect(attachBody?.ids?.length, 'Attached document should be returned').toBe(1)

      const attachedItem = attachBody?.items?.[0]
      expect(attachedItem?.hasContent, 'OCR-extracted document should have content').toBe(true)
      expect(attachedItem?.kind, 'Kind should be auto-detected and not remain other').not.toBe('other')
      expect(
        ['bill_of_lading', 'commercial_invoice', 'packing_list'],
        'Auto-detected kind should be one of the known document types',
      ).toContain(attachedItem?.kind)
    } finally {
      await deleteCustomsDemoFixture(request, token, caseId, attachmentIds)
    }
  })

  test('should flag OCR quality failure when document text is heavily broken', async ({ request }) => {
    test.slow()
    test.skip(!process.env.MISTRAL_API_KEY, 'Requires MISTRAL_API_KEY')

    let token: string | null = null
    let caseId: string | null = null
    const attachmentIds: string[] = []

    try {
      token = await getAuthToken(request, 'superadmin')
      caseId = await createCustomsCaseFixture(request, token, { reference: `QA-CUSTDOC-OCR-BROKEN-${Date.now()}` })

      const brokenContent = [
        '??? ??? ??? Bill ??? Lading ???',
        '??? ??? ??? ??? ??? ??? ??? ???',
        'Shipper: ??? ??? ???',
        '??? ??? ??? ??? ??? Consignee ??? ??? ???',
        '??? ??? ??? ??? ??? ??? ??? ??? ??? ???',
        '??? ??? ??? ??? ??? Description ??? ??? ???',
        '??? ??? ??? ??? ??? ??? Weight ??? ???',
        '??? ??? ??? ??? ??? ??? ??? ??? ??? ???',
      ].join('\n')

      const attachment = await uploadAttachmentFixture(request, token, {
        entityId: 'customs_documents.case',
        recordId: caseId,
        fileName: 'Broken_Document.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from(brokenContent, 'utf8'),
        tags: ['qa', 'customs_documents'],
      })
      attachmentIds.push(attachment.id)
      await setAttachmentContentFixture(attachment.id, brokenContent)

      const attachResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${caseId}/documents`, {
        token,
        data: { documents: [{ attachmentId: attachment.id, kind: 'bill_of_lading' }] },
      })
      expect(attachResponse.status(), 'POST /api/customs_documents/cases/:id/documents should return 201').toBe(201)

      const processResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${caseId}/process`, { token })
      expect(processResponse.status(), 'POST /api/customs_documents/cases/:id/process should return 200').toBe(200)
      const processBody = await readJsonSafe<ProcessCaseResponse>(processResponse)

      const ocrQualityCheck = processBody?.consistencyChecks?.find((check) => check.field === 'ocr_quality')
      expect(ocrQualityCheck, 'Processing broken text should produce an ocr_quality consistency check').toBeTruthy()
      expect(ocrQualityCheck?.status, 'OCR quality check for broken text should be fail').toBe('fail')
    } finally {
      await deleteCustomsDemoFixture(request, token, caseId, attachmentIds)
    }
  })

  test('should auto-detect kind from a real commercial invoice PDF uploaded with kind=other', async ({ request }) => {
    test.slow()
    test.skip(!process.env.MISTRAL_API_KEY, 'Requires MISTRAL_API_KEY')

    let token: string | null = null
    let caseId: string | null = null
    const attachmentIds: string[] = []

    try {
      token = await getAuthToken(request, 'superadmin')
      caseId = await createCustomsCaseFixture(request, token, { reference: `QA-CUSTDOC-OCR-KIND-${Date.now()}` })

      const pdfBuffer = readFileSync(path.join(ZADANIE_DIR, 'agencja celna 2/invoice_anon.pdf'))
      const attachment = await uploadAttachmentFixture(request, token, {
        entityId: 'customs_documents.case',
        recordId: caseId,
        fileName: 'invoice_anon.pdf',
        mimeType: 'application/pdf',
        buffer: pdfBuffer,
        tags: ['qa', 'customs_documents'],
      })
      attachmentIds.push(attachment.id)

      const attachResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${caseId}/documents`, {
        token,
        data: { documents: [{ attachmentId: attachment.id, kind: 'other' }] },
      })
      expect(attachResponse.status(), 'POST /api/customs_documents/cases/:id/documents should return 201').toBe(201)
      const attachBody = await readJsonSafe<AttachDocumentsResponse>(attachResponse)

      const attachedItem = attachBody?.items?.[0]
      expect(attachedItem?.kind, 'Kind should be auto-upgraded from other when OCR detects a known document type').not.toBe('other')
      expect(attachedItem?.kind, 'Invoice PDF should be auto-detected as commercial_invoice').toBe('commercial_invoice')
    } finally {
      await deleteCustomsDemoFixture(request, token, caseId, attachmentIds)
    }
  })

  test('should not produce an OCR quality flag for clean synthetic demo documents', async ({ request }) => {
    test.slow()

    let token: string | null = null
    let caseId: string | null = null
    const attachmentIds: string[] = []

    try {
      token = await getAuthToken(request, 'superadmin')
      caseId = await createCustomsCaseFixture(request, token, { reference: `QA-CUSTDOC-OCR-CLEAN-${Date.now()}` })
      attachmentIds.push(...await attachCustomsDocumentsFixture(request, token, caseId, createTyresDemoDocuments()))

      const processResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${caseId}/process`, { token })
      expect(processResponse.status(), 'POST /api/customs_documents/cases/:id/process should return 200').toBe(200)
      const processBody = await readJsonSafe<ProcessCaseResponse>(processResponse)

      const ocrQualityCheck = processBody?.consistencyChecks?.find((check) => check.field === 'ocr_quality')
      expect(ocrQualityCheck, 'Clean synthetic documents should not produce an ocr_quality consistency check').toBeUndefined()
    } finally {
      await deleteCustomsDemoFixture(request, token, caseId, attachmentIds)
    }
  })
})
