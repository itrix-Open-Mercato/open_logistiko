import { randomUUID } from 'node:crypto'
import type { EntityManager } from '@mikro-orm/postgresql'
import { registerCommand, type CommandHandler } from '@open-mercato/shared/lib/commands'
import { CrudHttpError } from '@open-mercato/shared/lib/crud/errors'
import { findOneWithDecryption } from '@open-mercato/shared/lib/encryption/find'
import { Attachment } from '@open-mercato/core/modules/attachments/data/entities'
import { resolveAttachmentAbsolutePath } from '@open-mercato/core/modules/attachments/lib/storage'
import type { DocumentParserService } from '../../document_parser/lib/pipeline'
import { CustomsCase, CustomsDocument, type CustomsDocumentKind, type CustomsDocumentStatus } from '../data/entities'
import { customsDocumentsAttachSchema, type CustomsDocumentsAttachInput } from '../data/validators'
import { emitCustomsDocumentsEvent } from '../events'

type AttachDocumentsResult = {
  documentIds: string[]
}

const OCR_CONFIDENCE_THRESHOLD = 60

function resolveDocumentStatus(
  contentText: string | null | undefined,
  ocrConfidence?: number,
): CustomsDocumentStatus {
  if (!contentText || contentText.trim().length === 0) return 'needs_review'
  if (ocrConfidence !== undefined && ocrConfidence < OCR_CONFIDENCE_THRESHOLD) return 'needs_review'
  return 'text_extracted'
}

const attachDocumentsCommand: CommandHandler<CustomsDocumentsAttachInput, AttachDocumentsResult> = {
  id: 'customs_documents.documents.attach',
  async execute(rawInput, ctx) {
    const input = customsDocumentsAttachSchema.parse(rawInput)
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

    const documentIds: string[] = []
    for (const item of input.documents) {
      const attachment = await findOneWithDecryption(
        em,
        Attachment,
        {
          id: item.attachmentId,
          tenantId: input.tenantId,
          organizationId: input.organizationId,
        },
        undefined,
        scope,
      )
      if (!attachment) {
        throw new CrudHttpError(404, { error: `Attachment not found: ${item.attachmentId}` })
      }

      const existing = await findOneWithDecryption(
        em,
        CustomsDocument,
        {
          caseId: input.caseId,
          attachmentId: item.attachmentId,
          tenantId: input.tenantId,
          organizationId: input.organizationId,
          deletedAt: null,
        },
        undefined,
        scope,
      )
      const parserService = ctx.container.resolve('documentParserService') as DocumentParserService
      let contentText: string | null = null
      let resolvedKind: CustomsDocumentKind = item.kind
      let parseResult: Awaited<ReturnType<DocumentParserService['parseDocument']>> | null = null

      if (attachment.storagePath) {
        const filePath = resolveAttachmentAbsolutePath(
          attachment.partitionCode,
          attachment.storagePath,
          attachment.storageDriver,
        )
        parseResult = await parserService.parseDocument({
          filePath,
          mimeType: attachment.mimeType,
          fileName: attachment.fileName,
        })
        contentText = parseResult.rawText
        if (item.kind === 'other' && parseResult.documentType) {
          resolvedKind = parseResult.documentType as CustomsDocumentKind
        }
      }

      if (existing) {
        existing.kind = resolvedKind
        existing.fileName = attachment.fileName ?? existing.fileName ?? null
        existing.mimeType = attachment.mimeType ?? existing.mimeType ?? null
        existing.contentText = contentText ?? existing.contentText ?? null
        existing.status = resolveDocumentStatus(existing.contentText, parseResult?.ocrConfidence)
        documentIds.push(existing.id)
        continue
      }

      const newId = randomUUID()
      const document = em.create(CustomsDocument, {
        id: newId,
        caseId: input.caseId,
        attachmentId: item.attachmentId,
        tenantId: input.tenantId,
        organizationId: input.organizationId,
        kind: resolvedKind,
        fileName: attachment.fileName ?? null,
        mimeType: attachment.mimeType ?? null,
        contentText,
        status: resolveDocumentStatus(contentText, parseResult?.ocrConfidence),
        extractedFieldsJson: null,
      })
      em.persist(document)
      documentIds.push(document.id)
    }

    customsCase.status = 'uploaded'
    await em.flush()

    await Promise.all(documentIds.map((documentId) =>
      emitCustomsDocumentsEvent('customs_documents.document.uploaded', {
        id: documentId,
        caseId: input.caseId,
        tenantId: input.tenantId,
        organizationId: input.organizationId,
      }, { persistent: true }),
    ))

    return { documentIds }
  },
  buildLog: ({ input, result }) => ({
    actionLabel: 'Attach customs documents',
    resourceKind: 'customs_documents.document',
    resourceId: input.caseId,
    tenantId: input.tenantId,
    organizationId: input.organizationId,
    snapshotAfter: {
      caseId: input.caseId,
      documentIds: result.documentIds,
      kinds: input.documents.map((document) => document.kind),
    },
  }),
}

registerCommand(attachDocumentsCommand)
