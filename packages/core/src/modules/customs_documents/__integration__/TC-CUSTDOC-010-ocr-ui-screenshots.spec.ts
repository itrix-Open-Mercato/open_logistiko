import { readFileSync, mkdirSync } from 'node:fs'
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
  type ProcessCaseResponse,
} from '@open-mercato/core/helpers/integration/customsDocumentsFixtures'
import { uploadAttachmentFixture } from '@open-mercato/core/helpers/integration/attachmentsFixtures'

const ZADANIE_DIR = path.join(__dirname, '../../../../../..', 'ZADANIE/data')
const SCREENSHOTS_DIR = path.join(__dirname, '../../../../../..', '.ai/qa/test-results/screenshots/TC-CUSTDOC-010')

type AttachDocumentsResponse = {
  ids?: unknown[]
  items?: Array<{ id?: unknown; kind?: unknown; hasContent?: unknown; status?: unknown }>
}

async function screenshot(page: import('@playwright/test').Page, name: string) {
  mkdirSync(SCREENSHOTS_DIR, { recursive: true })
  const filePath = path.join(SCREENSHOTS_DIR, `${name}.png`)
  await page.screenshot({ path: filePath, fullPage: true })
  console.log(`[screenshot] saved: ${filePath}`)
}

/**
 * TC-CUSTDOC-010: OCR pipeline end-to-end UI with explicit screenshots
 * Covers: uploading real PDFs from ZADANIE/data, Mistral OCR extraction,
 * case processing, consistency checks, HS candidates — documented via screenshots.
 */
test.describe('TC-CUSTDOC-010: OCR pipeline UI screenshots', () => {
  test.setTimeout(120_000)

  test('agencja celna 2 — full set: B/L + invoice + packing list via Mistral OCR', async ({ page, request }) => {
    test.skip(!process.env.MISTRAL_API_KEY, 'Requires MISTRAL_API_KEY')

    let token: string | null = null
    let caseId: string | null = null
    const attachmentIds: string[] = []
    const reference = `QA-CUSTDOC-SCREENSHOT-${Date.now()}`

    try {
      token = await getAuthToken(request, 'admin')

      // --- Create case ---
      caseId = await createCustomsCaseFixture(request, token, { reference })

      // --- Upload real PDFs ---
      const agency2Dir = path.join(ZADANIE_DIR, 'agencja celna 2')

      const blBuffer = readFileSync(path.join(agency2Dir, 'bill_of_lading_anon.pdf'))
      const blAttachment = await uploadAttachmentFixture(request, token, {
        entityId: 'customs_documents.case',
        recordId: caseId,
        fileName: 'bill_of_lading_anon.pdf',
        mimeType: 'application/pdf',
        buffer: blBuffer,
        tags: ['qa', 'customs_documents'],
      })
      attachmentIds.push(blAttachment.id)

      const invoiceBuffer = readFileSync(path.join(agency2Dir, 'invoice_anon.pdf'))
      const invoiceAttachment = await uploadAttachmentFixture(request, token, {
        entityId: 'customs_documents.case',
        recordId: caseId,
        fileName: 'invoice_anon.pdf',
        mimeType: 'application/pdf',
        buffer: invoiceBuffer,
        tags: ['qa', 'customs_documents'],
      })
      attachmentIds.push(invoiceAttachment.id)

      const packBuffer = readFileSync(path.join(agency2Dir, 'packlist_anon.pdf'))
      const packAttachment = await uploadAttachmentFixture(request, token, {
        entityId: 'customs_documents.case',
        recordId: caseId,
        fileName: 'packlist_anon.pdf',
        mimeType: 'application/pdf',
        buffer: packBuffer,
        tags: ['qa', 'customs_documents'],
      })
      attachmentIds.push(packAttachment.id)

      // --- Attach documents to case (OCR runs here on attach) ---
      const attachResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${caseId}/documents`, {
        token,
        data: {
          documents: [
            { attachmentId: blAttachment.id, kind: 'bill_of_lading' },
            { attachmentId: invoiceAttachment.id, kind: 'commercial_invoice' },
            { attachmentId: packAttachment.id, kind: 'packing_list' },
          ],
        },
      })
      expect(attachResponse.status(), 'Attach documents should return 201').toBe(201)
      const attachBody = await readJsonSafe<AttachDocumentsResponse>(attachResponse)
      console.log('[TC-010] attach ids:', attachBody?.ids?.length ?? 0)

      // --- Process case (OCR runs here if not already extracted on attach) ---
      const processResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${caseId}/process`, { token })
      expect(processResponse.status(), 'Process case should return 200').toBe(200)
      const processBody = await readJsonSafe<ProcessCaseResponse>(processResponse)
      console.log('[TC-010] process result:', JSON.stringify({
        documentCount: processBody?.documentCount,
        parsedDocumentCount: processBody?.parsedDocumentCount,
        checksCount: processBody?.consistencyChecks?.length,
        lineItemsCount: processBody?.lineItems?.length,
      }))
      expect(processBody?.parsedDocumentCount, 'At least one document should be parsed via Mistral OCR').toBeGreaterThan(0)

      // --- Open UI ---
      await login(page, 'admin')

      // Screenshot 1: Case list
      await page.goto('/backend/customs-documents', { waitUntil: 'domcontentloaded' })
      await expect(page.getByText(reference)).toBeVisible({ timeout: 15_000 })
      await screenshot(page, '01-case-list')

      // Screenshot 2: Case detail — documents section
      await page.goto(`/backend/customs-documents/${caseId}`, { waitUntil: 'domcontentloaded' })
      await expect(page.getByText('Uploaded documents')).toBeVisible({ timeout: 15_000 })
      await screenshot(page, '02-case-detail-documents')

      // Verify all 3 files visible
      await expect(page.getByText('bill_of_lading_anon.pdf')).toBeVisible()
      await expect(page.getByText('invoice_anon.pdf')).toBeVisible()
      await expect(page.getByText('packlist_anon.pdf')).toBeVisible()

      // At least one "Text extracted" badge (parsed docs)
      const parsedBadge = page.getByText(/Text extracted/i).first()
      await expect(parsedBadge).toBeVisible({ timeout: 10_000 })

      // Screenshot 3: Consistency checks section
      await expect(page.getByText('Consistency checks')).toBeVisible()
      await screenshot(page, '03-consistency-checks')

      // Screenshot 4: HS candidates section
      const candidatesSection = page.getByText('HS candidate review')
      await expect(candidatesSection).toBeVisible({ timeout: 10_000 })

      // Scroll to HS candidates
      await candidatesSection.scrollIntoViewIfNeeded()
      await screenshot(page, '04-hs-candidates')

      // Verify some candidate is shown
      const candidateCode = page.locator('[data-testid*="candidate"], .hs-candidate, [class*="candidate"]').first()
      const hsCodeText = page.getByText(/\d{10}/).first()
      await expect(hsCodeText).toBeVisible({ timeout: 10_000 })

      // Screenshot 5: full page scroll to bottom
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      await page.waitForTimeout(500)
      await screenshot(page, '05-case-detail-bottom')

      console.log(`[TC-010] All screenshots saved to: ${SCREENSHOTS_DIR}`)
    } finally {
      await deleteCustomsDemoFixture(request, token, caseId, attachmentIds)
    }
  })

  test('agencja celna 1 — MBL + invoice/packing combined PDF via Mistral OCR', async ({ page, request }) => {
    test.skip(!process.env.MISTRAL_API_KEY, 'Requires MISTRAL_API_KEY')

    let token: string | null = null
    let caseId: string | null = null
    const attachmentIds: string[] = []
    const reference = `QA-CUSTDOC-SCREENSHOT-AC1-${Date.now()}`

    try {
      token = await getAuthToken(request, 'admin')
      caseId = await createCustomsCaseFixture(request, token, { reference })

      const agency1Dir = path.join(ZADANIE_DIR, 'agencja celna 1')

      const mblBuffer = readFileSync(path.join(agency1Dir, 'MBL_COPY_anon.pdf'))
      const mblAttachment = await uploadAttachmentFixture(request, token, {
        entityId: 'customs_documents.case',
        recordId: caseId,
        fileName: 'MBL_COPY_anon.pdf',
        mimeType: 'application/pdf',
        buffer: mblBuffer,
        tags: ['qa', 'customs_documents'],
      })
      attachmentIds.push(mblAttachment.id)

      const invPackBuffer = readFileSync(path.join(agency1Dir, 'invoice_packing_list_anon.pdf'))
      const invPackAttachment = await uploadAttachmentFixture(request, token, {
        entityId: 'customs_documents.case',
        recordId: caseId,
        fileName: 'invoice_packing_list_anon.pdf',
        mimeType: 'application/pdf',
        buffer: invPackBuffer,
        tags: ['qa', 'customs_documents'],
      })
      attachmentIds.push(invPackAttachment.id)

      const attachResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${caseId}/documents`, {
        token,
        data: {
          documents: [
            { attachmentId: mblAttachment.id, kind: 'bill_of_lading' },
            { attachmentId: invPackAttachment.id, kind: 'commercial_invoice' },
          ],
        },
      })
      expect(attachResponse.status(), 'Attach documents should return 201').toBe(201)
      const attachBody = await readJsonSafe<AttachDocumentsResponse>(attachResponse)
      console.log('[TC-010-AC1] attach ids:', attachBody?.ids?.length ?? 0)

      const processResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${caseId}/process`, { token })
      expect(processResponse.status(), 'Process case should return 200').toBe(200)
      const processBody = await readJsonSafe<ProcessCaseResponse>(processResponse)
      console.log('[TC-010-AC1] parsed:', processBody?.parsedDocumentCount, '/', processBody?.documentCount)

      await login(page, 'admin')
      await page.goto(`/backend/customs-documents/${caseId}`, { waitUntil: 'domcontentloaded' })
      await expect(page.getByText('Uploaded documents')).toBeVisible({ timeout: 15_000 })

      await screenshot(page, '06-agencja-celna-1-detail')

      await expect(page.getByText('MBL_COPY_anon.pdf')).toBeVisible()
      await expect(page.getByText('invoice_packing_list_anon.pdf')).toBeVisible()

      await expect(page.getByText('Consistency checks')).toBeVisible()
      await screenshot(page, '07-agencja-celna-1-checks')

      console.log(`[TC-010-AC1] Screenshots saved to: ${SCREENSHOTS_DIR}`)
    } finally {
      await deleteCustomsDemoFixture(request, token, caseId, attachmentIds)
    }
  })
})
