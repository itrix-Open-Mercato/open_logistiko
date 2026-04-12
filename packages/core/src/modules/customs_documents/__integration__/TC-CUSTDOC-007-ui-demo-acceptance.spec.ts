import { expect, test } from '@playwright/test'
import { apiRequest, getAuthToken } from '@open-mercato/core/helpers/integration/api'
import { login } from '@open-mercato/core/helpers/integration/auth'
import { expectId, readJsonSafe } from '@open-mercato/core/helpers/integration/generalFixtures'
import {
  attachCustomsDocumentsFixture,
  createCustomsCaseFixture,
  createOpenLogistikoSitrakDemoDocuments,
  deleteCustomsDemoFixture,
  type CandidateListResponse,
  type HsDecisionResponse,
  type ProcessCaseResponse,
} from '@open-mercato/core/helpers/integration/customsDocumentsFixtures'

/**
 * TC-CUSTDOC-007: Customs Documents UI demo acceptance coverage
 * Covers: product list, discrepancy review, history-backed HS candidate, ISZTAR4 initiation, HS selection, and CSV export.
 */
test.describe('TC-CUSTDOC-007: Customs Documents UI demo acceptance coverage', () => {
  test('should let an agent review discrepancies, use HS candidates, select a code, and export results', async ({ page, request }) => {
    test.slow()

    let token: string | null = null
    let historyCaseId: string | null = null
    let reviewCaseId: string | null = null
    const historyAttachmentIds: string[] = []
    const reviewAttachmentIds: string[] = []
    const historyReference = `QA-CUSTDOC-UI-HISTORY-${Date.now()}`
    const reviewReference = `QA-CUSTDOC-UI-ACCEPT-${Date.now()}`

    try {
      token = await getAuthToken(request, 'admin')

      historyCaseId = await createCustomsCaseFixture(request, token, { reference: historyReference })
      historyAttachmentIds.push(...await attachCustomsDocumentsFixture(request, token, historyCaseId, createOpenLogistikoSitrakDemoDocuments()))
      const historyProcessResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${historyCaseId}/process`, { token })
      expect(historyProcessResponse.status(), 'History fixture processing should return 200').toBe(200)
      const historyProcessBody = await readJsonSafe<ProcessCaseResponse>(historyProcessResponse)
      const historyLineItemId = expectId(historyProcessBody?.lineItems?.[0]?.id, 'History fixture should have a line item')
      const historyCandidatesResponse = await apiRequest(request, 'GET', `/api/customs_documents/line-items/${historyLineItemId}/candidates`, { token })
      const historyCandidatesBody = await readJsonSafe<CandidateListResponse>(historyCandidatesResponse)
      const historyCandidateId = expectId(
        historyCandidatesBody?.items?.find((candidate) => candidate.hsCode === '8701211000')?.id,
        'History fixture should have a tractor candidate',
      )
      const historyDecisionResponse = await apiRequest(request, 'POST', `/api/customs_documents/line-items/${historyLineItemId}/select-hs`, {
        token,
        data: { candidateId: historyCandidateId, note: 'QA UI history seed' },
      })
      expect(historyDecisionResponse.status(), 'History fixture HS selection should return 201').toBe(201)
      const historyDecisionBody = await readJsonSafe<HsDecisionResponse>(historyDecisionResponse)
      expect(historyDecisionBody?.selectedHsCode, 'History fixture should store the selected code').toBe('8701211000')

      reviewCaseId = await createCustomsCaseFixture(request, token, { reference: reviewReference })
      reviewAttachmentIds.push(...await attachCustomsDocumentsFixture(request, token, reviewCaseId, createOpenLogistikoSitrakDemoDocuments({
        packing_list: [
          'PACKING LIST',
          'Seller (Set 2): Seller Set 2 [Jinan, Shandong, China]',
          'DATE: 2026-01-21 INVOICE NO.: YE253201XS-6',
          'Buyer: Buyer Set 2 [Warsaw, Poland]',
          'TOTAL',
          '2',
          '17,000.00',
          '17,000.00',
        ].join('\n'),
      })))
      const reviewProcessResponse = await apiRequest(request, 'POST', `/api/customs_documents/cases/${reviewCaseId}/process`, { token })
      expect(reviewProcessResponse.status(), 'Review fixture processing should return 200').toBe(200)

      await login(page, 'admin')
      await page.route('**/api/customs_documents/reference/isztar4/enrich', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            hsCode: '8701211000',
            date: '2026-04-11',
            language: 'PL',
            source: 'live',
            summary: {
              measureCount: 1,
              taxCount: 1,
              dutyExpressions: ['Third country duty'],
              supplementaryUnits: [],
            },
            error: null,
          }),
        })
      })
      await page.goto(`/backend/customs-documents/${reviewCaseId}`, { waitUntil: 'domcontentloaded' })

      await expect(page.getByText(reviewReference, { exact: true })).toBeVisible()
      await expect(page.getByText('Uploaded documents')).toBeVisible()
      await expect(page.getByText('Bill_of_Lading_Set_2.pdf')).toBeVisible()
      await expect(page.getByText('Commercial_Invoice_Set_2.pdf')).toBeVisible()
      await expect(page.getByText('Packing_List_Set_2.pdf')).toBeVisible()

      await expect(page.getByText('Consistency checks')).toBeVisible()
      await expect(page.getByText('gross_weight_kg')).toBeVisible()
      await expect(page.getByText('Mismatch').first()).toBeVisible()
      await expect(page.getByText('17800 kg').first()).toBeVisible()
      await expect(page.getByText('17000 kg').first()).toBeVisible()

      await expect(page.getByText('HS candidate review')).toBeVisible()
      await expect(page.getByText('SITRAK C7H 4x2 TRACTOR', { exact: true }).first()).toBeVisible()
      await expect(page.getByText('SITRAK C7H 6x4 GRAIN CHASSIS', { exact: true }).first()).toBeVisible()
      await expect(page.getByText('8701211000', { exact: true }).first()).toBeVisible()
      await expect(page.getByText('New road tractors').first()).toBeVisible()
      await expect(page.getByText(/history match/i).first()).toBeVisible()
      await expect(page.getByText('Language: en').first()).toBeVisible()
      await expect(page.getByText('Normalized description: SITRAK C7H 4x2 TRACTOR').first()).toBeVisible()
      await expect(page.getByText(/Score:/).first()).toBeVisible()

      await page.getByRole('button', { name: 'Enrich ISZTAR4' }).first().click()
      await expect(page.getByText(/Live|Cache|Error/).first()).toBeVisible({ timeout: 30_000 })

      const selectHsButton = page.getByRole('button', { name: 'Select HS' }).first()
      await expect(selectHsButton).toBeEnabled()
      await selectHsButton.click()
      await expect(page.getByText('HS code selected').first()).toBeVisible()
      await expect(page.getByTestId('customs-selected-hs-decision').filter({ hasText: 'Selected HS' }).filter({ hasText: '8701211000' }).first()).toBeVisible()

      const downloadPromise = page.waitForEvent('download')
      await page.getByRole('link', { name: 'Export WinSAD CSV' }).click()
      const download = await downloadPromise
      expect(download.suggestedFilename(), 'CSV export should have a customs case file name').toContain('customs-case-')
      expect(download.suggestedFilename(), 'CSV export should expose the WinSAD-ready variant').toContain('winsad')
    } finally {
      await deleteCustomsDemoFixture(request, token, reviewCaseId, reviewAttachmentIds)
      await deleteCustomsDemoFixture(request, token, historyCaseId, historyAttachmentIds)
    }
  })
})
