import { randomUUID } from 'node:crypto'
import type { EntityManager } from '@mikro-orm/postgresql'
import { registerCommand, type CommandHandler } from '@open-mercato/shared/lib/commands'
import { CrudHttpError } from '@open-mercato/shared/lib/crud/errors'
import { findOneWithDecryption } from '@open-mercato/shared/lib/encryption/find'
import { CustomsCase, CustomsLineItem } from '../data/entities'
import { customsLineItemCreateSchema, type CustomsLineItemCreateInput } from '../data/validators'
import { emitCustomsDocumentsEvent } from '../events'
import { buildHsCandidateDrafts } from '../lib/hsCandidates'
import { saveCandidateDrafts } from './processing'

type CreateLineItemResult = {
  lineItemId: string
  caseId: string
}

const createLineItemCommand: CommandHandler<CustomsLineItemCreateInput, CreateLineItemResult> = {
  id: 'customs_documents.line_items.create',
  async execute(rawInput, ctx) {
    const input = customsLineItemCreateSchema.parse(rawInput)
    if (ctx.auth?.tenantId && ctx.auth.tenantId !== input.tenantId) {
      throw new CrudHttpError(403, { error: 'Tenant scope mismatch' })
    }
    if (ctx.selectedOrganizationId && ctx.selectedOrganizationId !== input.organizationId) {
      throw new CrudHttpError(403, { error: 'Organization scope mismatch' })
    }

    const em = (ctx.container.resolve('em') as EntityManager).fork()
    const scope = { tenantId: input.tenantId, organizationId: input.organizationId }

    const customsCase = await findOneWithDecryption(em, CustomsCase, {
      id: input.caseId,
      tenantId: input.tenantId,
      organizationId: input.organizationId,
      deletedAt: null,
    }, undefined, scope)
    if (!customsCase) throw new CrudHttpError(404, { error: 'Customs case not found' })

    const lineItemId = randomUUID()
    const lineItem = em.create(CustomsLineItem, {
      id: lineItemId,
      caseId: input.caseId,
      tenantId: input.tenantId,
      organizationId: input.organizationId,
      description: input.description,
      quantity: input.quantity ?? null,
      grossWeightKg: input.grossWeightKg ?? null,
      netWeightKg: input.netWeightKg ?? null,
      invoiceHsCode: input.invoiceHsCode ?? null,
      status: 'pending',
      sourceJson: null,
    })
    em.persist(lineItem)
    await em.flush()

    // Run HS scoring immediately so candidates appear right away
    const drafts = buildHsCandidateDrafts(lineItem)
    if (drafts.length) {
      await saveCandidateDrafts(em, lineItem, drafts, scope)
      lineItem.status = 'candidates_ready'
      await em.flush()
    }

    await emitCustomsDocumentsEvent('customs_documents.line_item.created', {
      id: lineItemId,
      caseId: input.caseId,
      tenantId: input.tenantId,
      organizationId: input.organizationId,
    }, { persistent: true })

    return { lineItemId, caseId: input.caseId }
  },
  buildLog: ({ input, result }) => ({
    actionLabel: 'Add customs line item manually',
    resourceKind: 'customs_documents.line_item',
    resourceId: result.lineItemId,
    tenantId: input.tenantId,
    organizationId: input.organizationId,
    snapshotAfter: {
      caseId: result.caseId,
      description: input.description,
      invoiceHsCode: input.invoiceHsCode,
    },
  }),
}

registerCommand(createLineItemCommand)
