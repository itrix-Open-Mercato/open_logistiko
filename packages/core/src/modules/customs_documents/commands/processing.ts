import type { EntityManager } from '@mikro-orm/postgresql'
import { randomUUID } from 'node:crypto'
import { registerCommand, type CommandHandler } from '@open-mercato/shared/lib/commands'
import { CrudHttpError } from '@open-mercato/shared/lib/crud/errors'
import { findOneWithDecryption, findWithDecryption } from '@open-mercato/shared/lib/encryption/find'
import { Attachment } from '@open-mercato/core/modules/attachments/data/entities'
import { resolveAttachmentAbsolutePath } from '@open-mercato/core/modules/attachments/lib/storage'
import { assessOcrConfidence, type DocumentParserService } from '../../document_parser/lib/pipeline'
import {
  CustomsCase,
  CustomsConsistencyCheck,
  CustomsDocument,
  CustomsHsCandidate,
  CustomsHsDecision,
  CustomsHsMeasureCache,
  CustomsLineItem,
  type CustomsConsistencyStatus,
} from '../data/entities'
import { customsCaseProcessSchema, type CustomsCaseProcessInput } from '../data/validators'
import { buildConsistencyChecks, extractCustomsFields, type CustomsDocumentFacts } from '../lib/extraction'
import { buildHsCandidateDrafts, type HsCandidateHistory } from '../lib/hsCandidates'
import { fetchIsztar4Measures } from '../lib/isztar4'
import { emitCustomsDocumentsEvent } from '../events'

type ProcessCaseResult = {
  caseId: string
  documentCount: number
  parsedDocumentCount: number
  checkIds: string[]
  lineItemIds: string[]
  candidateIds: string[]
}

export async function saveCandidateDrafts(
  em: EntityManager,
  lineItem: CustomsLineItem,
  drafts: ReturnType<typeof buildHsCandidateDrafts>,
  scope: { tenantId: string; organizationId: string },
): Promise<CustomsHsCandidate[]> {
  const candidates = drafts.map((draft) => em.create(CustomsHsCandidate, {
    id: randomUUID(),
    caseId: lineItem.caseId,
    lineItemId: lineItem.id,
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    hsCode: draft.hsCode,
    description: draft.description,
    score: String(draft.score),
    explanation: draft.explanation,
    sourceBreakdownJson: draft.sourceBreakdown,
  }))
  candidates.forEach((candidate) => em.persist(candidate))
  return candidates
}

function hasBlockingFinding(status: CustomsConsistencyStatus): boolean {
  return status === 'fail' || status === 'missing_source'
}

function formatDecimal(value: number | null): string | null {
  return value === null ? null : String(value)
}

function currentDate(): string {
  return new Date().toISOString().slice(0, 10)
}

function selectBestFact(facts: CustomsDocumentFacts[]): CustomsDocumentFacts {
  return facts.find((fact) => fact.kind === 'commercial_invoice' && fact.productDescription)
    ?? facts.find((fact) => fact.productDescription)
    ?? facts[0]
}

function getFactProductDescriptions(fact: CustomsDocumentFacts): string[] {
  if (fact.productDescriptions.length) return fact.productDescriptions
  return fact.productDescription ? [fact.productDescription] : ['Unspecified goods']
}

async function enrichTopCandidate(em: EntityManager, candidate: CustomsHsCandidate, date: string): Promise<void> {
  const cached = await findOneWithDecryption(em, CustomsHsMeasureCache, {
    hsCode: candidate.hsCode,
    date,
    language: 'PL',
  })
  try {
    const { raw, summary } = await fetchIsztar4Measures({
      hsCode: candidate.hsCode,
      date,
      language: 'PL',
    })
    const record = cached ?? em.create(CustomsHsMeasureCache, {
      hsCode: candidate.hsCode,
      date,
      language: 'PL',
      source: 'live',
      fetchedAt: new Date(),
    })
    record.source = 'live'
    record.summaryJson = summary
    record.rawResponseJson = raw
    record.errorMessage = null
    record.fetchedAt = new Date()
    if (!cached) em.persist(record)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'ISZTAR4 enrichment failed'
    const record = cached ?? em.create(CustomsHsMeasureCache, {
      hsCode: candidate.hsCode,
      date,
      language: 'PL',
      source: 'live',
      fetchedAt: new Date(),
    })
    record.errorMessage = message
    record.fetchedAt = new Date()
    if (!cached) em.persist(record)
  }
}

async function loadHsDecisionHistory(
  em: EntityManager,
  scope: { tenantId: string; organizationId: string },
  excludedLineItemIds: Set<string>,
): Promise<HsCandidateHistory[]> {
  const decisions = await findWithDecryption(
    em,
    CustomsHsDecision,
    {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      deletedAt: null,
    },
    { orderBy: { createdAt: 'desc' }, limit: 100 },
    scope,
  )
  if (!decisions.length) return []
  const lineItems = await findWithDecryption(
    em,
    CustomsLineItem,
    {
      id: { $in: decisions.map((decision) => decision.lineItemId) },
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      deletedAt: null,
    },
    {},
    scope,
  )
  const lineItemById = new Map(lineItems.map((lineItem) => [lineItem.id, lineItem]))
  return decisions
    .map((decision) => {
      if (excludedLineItemIds.has(decision.lineItemId)) return null
      const lineItem = lineItemById.get(decision.lineItemId)
      if (!lineItem) return null
      return {
        description: lineItem.description,
        hsCode: decision.selectedHsCode,
        hsDescription: decision.selectedDescription ?? null,
        confidenceScore: decision.confidenceScore ?? null,
      }
    })
    .filter((item): item is HsCandidateHistory => item !== null)
}

const processCaseCommand: CommandHandler<CustomsCaseProcessInput, ProcessCaseResult> = {
  id: 'customs_documents.cases.process',
  async execute(rawInput, ctx) {
    const input = customsCaseProcessSchema.parse(rawInput)
    if (ctx.auth?.tenantId && ctx.auth.tenantId !== input.tenantId) {
      throw new CrudHttpError(403, { error: 'Tenant scope mismatch' })
    }
    if (ctx.selectedOrganizationId && ctx.selectedOrganizationId !== input.organizationId) {
      throw new CrudHttpError(403, { error: 'Organization scope mismatch' })
    }

    const em = (ctx.container.resolve('em') as EntityManager).fork()
    const scope = { tenantId: input.tenantId, organizationId: input.organizationId }
    const customsCase = await findOneWithDecryption(
      em,
      CustomsCase,
      {
        id: input.caseId,
        tenantId: input.tenantId,
        organizationId: input.organizationId,
        deletedAt: null,
      },
      undefined,
      scope,
    )
    if (!customsCase) {
      throw new CrudHttpError(404, { error: 'Customs case not found' })
    }

    const documents = await findWithDecryption(
      em,
      CustomsDocument,
      {
        caseId: input.caseId,
        tenantId: input.tenantId,
        organizationId: input.organizationId,
        deletedAt: null,
      },
      { orderBy: { createdAt: 'asc' } },
      scope,
    )
    if (!documents.length) {
      throw new CrudHttpError(400, { error: 'No customs documents attached to this case' })
    }

    const OCR_CONFIDENCE_THRESHOLD = 60
    const facts: CustomsDocumentFacts[] = []
    const ocrQualityIssues: Array<{ documentId: string; fileName: string | null; confidence: number }> = []

    for (const document of documents) {
      let ocrConfidence: number | null = null

      if (!document.contentText?.trim()) {
        const attachment = await findOneWithDecryption(
          em,
          Attachment,
          {
            id: document.attachmentId,
            tenantId: input.tenantId,
            organizationId: input.organizationId,
          },
          undefined,
          scope,
        )
        if (attachment?.storagePath) {
          const parserService = ctx.container.resolve('documentParserService') as DocumentParserService
          const filePath = resolveAttachmentAbsolutePath(
            attachment.partitionCode,
            attachment.storagePath,
            attachment.storageDriver,
          )
          const parseResult = await parserService.parseDocument({
            filePath,
            mimeType: attachment.mimeType,
            fileName: attachment.fileName,
          })
          document.contentText = parseResult.rawText
          ocrConfidence = parseResult.ocrConfidence
        }
      } else {
        // Document already has content — always re-evaluate OCR quality on the final text
        ocrConfidence = assessOcrConfidence(document.contentText!)
      }

      const extracted = extractCustomsFields(document.kind, document.contentText)
      document.extractedFieldsJson = extracted

      const hasText = Boolean(document.contentText?.trim())
      const isLowConfidence = ocrConfidence !== null && ocrConfidence < OCR_CONFIDENCE_THRESHOLD
      document.status = hasText && !isLowConfidence ? 'parsed' : 'needs_review'

      if (isLowConfidence && ocrConfidence !== null) {
        ocrQualityIssues.push({ documentId: document.id, fileName: document.fileName ?? null, confidence: ocrConfidence })
      }

      facts.push({
        documentId: document.id,
        kind: document.kind,
        ...extracted,
      })
    }
    const oldChecks = await findWithDecryption(
      em,
      CustomsConsistencyCheck,
      {
        caseId: input.caseId,
        tenantId: input.tenantId,
        organizationId: input.organizationId,
        deletedAt: null,
      },
      {},
      scope,
    )
    for (const check of oldChecks) {
      check.deletedAt = new Date()
    }
    const oldLineItems = await findWithDecryption(
      em,
      CustomsLineItem,
      {
        caseId: input.caseId,
        tenantId: input.tenantId,
        organizationId: input.organizationId,
        deletedAt: null,
      },
      {},
      scope,
    )
    const oldLineItemIds = oldLineItems.map((item) => item.id)
    for (const lineItem of oldLineItems) {
      lineItem.deletedAt = new Date()
    }
    if (oldLineItemIds.length) {
      const oldCandidates = await findWithDecryption(
        em,
        CustomsHsCandidate,
        {
          lineItemId: { $in: oldLineItemIds },
          tenantId: input.tenantId,
          organizationId: input.organizationId,
          deletedAt: null,
        },
        {},
        scope,
      )
      for (const candidate of oldCandidates) {
        candidate.deletedAt = new Date()
      }
    }

    const drafts = buildConsistencyChecks(facts)
    const ocrQualityDrafts = ocrQualityIssues.map((issue) => ({
      field: 'ocr_quality',
      sourceA: issue.fileName ?? issue.documentId,
      sourceB: 'mistral_ocr',
      valueA: String(issue.confidence),
      valueB: '60',
      status: 'fail' as const,
      message: `Document text extraction confidence is low (${issue.confidence}/100). The file may contain scanned content with unreadable fonts. Please verify the extracted data manually.`,
      evidenceJson: { documentId: issue.documentId, ocrConfidence: issue.confidence, threshold: 60 },
    }))
    const checks = [...drafts, ...ocrQualityDrafts].map((draft) => em.create(CustomsConsistencyCheck, {
      id: randomUUID(),
      caseId: input.caseId,
      tenantId: input.tenantId,
      organizationId: input.organizationId,
      field: draft.field,
      sourceA: draft.sourceA,
      sourceB: draft.sourceB,
      valueA: draft.valueA,
      valueB: draft.valueB,
      status: draft.status,
      message: draft.message,
      evidenceJson: draft.evidenceJson,
    }))
    checks.forEach((check) => em.persist(check))
    const bestFact = selectBestFact(facts)
    const history = await loadHsDecisionHistory(em, scope, new Set(oldLineItemIds))
    const lineItems: CustomsLineItem[] = []
    const candidates: CustomsHsCandidate[] = []
    const isztar4Date = currentDate()
    for (const [index, description] of getFactProductDescriptions(bestFact).entries()) {
      const lineItem = em.create(CustomsLineItem, {
        id: randomUUID(),
        caseId: input.caseId,
        tenantId: input.tenantId,
        organizationId: input.organizationId,
        description,
        quantity: formatDecimal(bestFact.quantity),
        grossWeightKg: formatDecimal(bestFact.grossWeightKg),
        netWeightKg: formatDecimal(bestFact.netWeightKg),
        invoiceHsCode: bestFact.invoiceHsCode,
        status: 'candidates_ready',
        sourceJson: {
          documentId: bestFact.documentId,
          documentKind: bestFact.kind,
          lineItemIndex: index,
          facts,
        },
      })
      em.persist(lineItem)
      lineItems.push(lineItem)
      const candidateDrafts = buildHsCandidateDrafts(lineItem, history)
      const lineCandidates = candidateDrafts.map((draft) => em.create(CustomsHsCandidate, {
        id: randomUUID(),
        caseId: input.caseId,
        lineItemId: lineItem.id,
        tenantId: input.tenantId,
        organizationId: input.organizationId,
        hsCode: draft.hsCode,
        description: draft.description,
        score: String(draft.score),
        explanation: draft.explanation,
        sourceBreakdownJson: draft.sourceBreakdown,
      }))
      lineCandidates.forEach((candidate) => em.persist(candidate))
      candidates.push(...lineCandidates)
      const topCandidate = lineCandidates[0]
      if (topCandidate) {
        await enrichTopCandidate(em, topCandidate, isztar4Date)
      }
    }

    const parsedDocumentCount = documents.filter((document) => document.status === 'parsed').length
    customsCase.status = checks.some((check) => hasBlockingFinding(check.status)) ? 'review_required' : 'processing'
    await em.flush()

    await Promise.all([
      ...documents.map((document) =>
        emitCustomsDocumentsEvent('customs_documents.document.parsed', {
          id: document.id,
          caseId: input.caseId,
          tenantId: input.tenantId,
          organizationId: input.organizationId,
          status: document.status,
        }, { persistent: true }),
      ),
      emitCustomsDocumentsEvent('customs_documents.case.consistency_checked', {
        id: input.caseId,
        reference: customsCase.reference,
        status: customsCase.status,
        tenantId: input.tenantId,
        organizationId: input.organizationId,
        checkCount: checks.length,
        blockingFindingCount: checks.filter((check) => hasBlockingFinding(check.status)).length,
      }, { persistent: true }),
      ...lineItems.map((lineItem) =>
        emitCustomsDocumentsEvent('customs_documents.line_item.candidates_retrieved', {
          id: lineItem.id,
          caseId: input.caseId,
          tenantId: input.tenantId,
          organizationId: input.organizationId,
          candidateCount: candidates.filter((candidate) => candidate.lineItemId === lineItem.id).length,
        }, { persistent: true }),
      ),
    ])

    return {
      caseId: input.caseId,
      documentCount: documents.length,
      parsedDocumentCount,
      checkIds: checks.map((check) => check.id),
      lineItemIds: lineItems.map((lineItem) => lineItem.id),
      candidateIds: candidates.map((candidate) => candidate.id),
    }
  },
  buildLog: ({ input, result }) => ({
    actionLabel: 'Process customs case documents',
    resourceKind: 'customs_documents.case',
    resourceId: input.caseId,
    tenantId: input.tenantId,
    organizationId: input.organizationId,
    snapshotAfter: {
      caseId: result.caseId,
      documentCount: result.documentCount,
      parsedDocumentCount: result.parsedDocumentCount,
      checkIds: result.checkIds,
      lineItemIds: result.lineItemIds,
      candidateIds: result.candidateIds,
    },
  }),
}

registerCommand(processCaseCommand)
