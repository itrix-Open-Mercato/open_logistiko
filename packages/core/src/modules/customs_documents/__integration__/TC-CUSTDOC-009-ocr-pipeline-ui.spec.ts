import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
import { apiRequest, getAuthToken } from '@open-mercato/core/helpers/integration/api'
import { login } from '@open-mercato/core/helpers/integration/auth'
import { readJsonSafe } from '@open-mercato/core/helpers/integration/generalFixtures'
import {
  createCustomsCaseFixture,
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
 * TC-CUSTDOC-009: OCR pipeline UI coverage
 * Covers: OCR quality warning in UI, processed real document visibility, and auto-detected kind label.
 */
test.describe('TC-CUSTDOC-009: OCR pipeline UI coverage', () => {
  test('should show OCR quality warning in the UI for a document with heavily broken text', async ({ page, request }) => {
    test.slow()
    test.skip(!process.env.MISTRAL_API_KEY, 'Requires MISTRAL_API_KEY')

    let token: string | null = null
    let caseId: string | null = null
    const attachmentIds: string[] = []

    try {
      token = await getAuthToken(request, 'admin')
      caseId = await createCustomsCaseFixture(request, token, { reference: `QA-CUSTDOC-UI-OCR-WARN-${Date.now()}` })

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

      await login(page, 'admin')
      await page.goto(`/backend/customs-documents/${caseId}`, { waitUntil: 'domcontentloaded' })

      await expect(page.getByText('Consistency checks')).toBeVisible()
      await expect(page.getByText('ocr_quality')).toBeVisible()

      const ocrWarning = page.getByText(/confidence|OCR/i).first()
      await expect(ocrWarning).toBeVisible()

      const failBadge = page.getByText(/fail/i).first()
      await expect(failBadge).toBeVisible()
    } finally {
      await deleteCustomsDemoFixture(request, token, caseId, attachmentIds)
    }
  })

  test('should display a processed real invoice PDF with extracted content or needs-review status', async ({ page, request }) => {
    test.slow()
    test.skip(!process.env.MISTRAL_API_KEY, 'Requires MISTRAL_API_KEY')

    let token: string | null = null
    let caseId: string | null = null
    const attachmentIds: string[] = []

    try {
      token = await getAuthToken(request, 'admin')
      caseId = await createCustomsCaseFixture(request, token, { reference: `QA-CUSTDOC-UI-OCR-REAL-${Date.now()}` })

      const pdfBuffer = readFileSync(path.join(ZADANIE_DIR, 'agencja celna 1/invoice_packing_list_anon.pdf'))
      const attachment = await uploadAttachmentFixture(request, token, {
        entityId: 'customs_documents.case',
        recordId: caseId,
        fileName: 'invoice_packing_list_anon.pdf',
        mimeType: 'application/pdf',
        buffer: pdfBuffer,
        tags: ['qa', 'customs_documents'],
      })
      attachmentIds.push(attachment.id)

      const attachResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${caseId}/documents`, {
        token,
        data: { documents: [{ attachmentId: attachment.id, kind: 'commercial_invoice' }] },
      })
      expect(attachResponse.status(), 'POST /api/customs_documents/cases/:id/documents should return 201').toBe(201)

      const processResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${caseId}/process`, { token })
      expect(processResponse.status(), 'POST /api/customs_documents/cases/:id/process should return 200').toBe(200)

      await login(page, 'admin')

      let jsError: Error | null = null
      page.on('pageerror', (err) => { jsError = err })

      await page.goto(`/backend/customs-documents/${caseId}`, { waitUntil: 'domcontentloaded' })

      await expect(page.getByText('invoice_packing_list_anon.pdf')).toBeVisible()
      await expect(page.getByText('Uploaded documents')).toBeVisible()

      const documentStatus = page.getByText(/Text extracted|Needs review/i).first()
      await expect(documentStatus).toBeVisible()

      expect(jsError, 'No JavaScript error should be thrown on the case page with a real PDF').toBeNull()
    } finally {
      await deleteCustomsDemoFixture(request, token, caseId, attachmentIds)
    }
  })

  test('should show the auto-detected kind label in the UI when document was uploaded with kind=other', async ({ page, request }) => {
    test.slow()
    test.skip(!process.env.MISTRAL_API_KEY, 'Requires MISTRAL_API_KEY')

    let token: string | null = null
    let caseId: string | null = null
    const attachmentIds: string[] = []

    try {
      token = await getAuthToken(request, 'admin')
      caseId = await createCustomsCaseFixture(request, token, { reference: `QA-CUSTDOC-UI-OCR-KIND-${Date.now()}` })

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
      const detectedKind = String(attachBody?.items?.[0]?.kind ?? '')
      expect(detectedKind, 'Kind should be auto-detected and not remain other after OCR').not.toBe('other')

      const processResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${caseId}/process`, { token })
      expect(processResponse.status(), 'POST /api/customs_documents/cases/:id/process should return 200').toBe(200)

      await login(page, 'admin')
      await page.goto(`/backend/customs-documents/${caseId}`, { waitUntil: 'domcontentloaded' })

      await expect(page.getByText('Uploaded documents')).toBeVisible()
      await expect(page.getByText('bill_of_lading_anon.pdf')).toBeVisible()

      const kindLabelMap: Record<string, string> = {
        bill_of_lading: 'Bill of Lading',
        commercial_invoice: 'Commercial Invoice',
        packing_list: 'Packing List',
      }
      const expectedLabel = kindLabelMap[detectedKind] ?? detectedKind
      await expect(page.getByText(expectedLabel).first()).toBeVisible()
      await expect(page.getByText('Other').first()).not.toBeVisible()
    } finally {
      await deleteCustomsDemoFixture(request, token, caseId, attachmentIds)
    }
  })
})
