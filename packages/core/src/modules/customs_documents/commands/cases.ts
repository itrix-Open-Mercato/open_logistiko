import { registerCommand, type CommandHandler } from '@open-mercato/shared/lib/commands'
import type { EntityManager } from '@mikro-orm/postgresql'
import { CrudHttpError } from '@open-mercato/shared/lib/crud/errors'
import { findOneWithDecryption } from '@open-mercato/shared/lib/encryption/find'
import { CustomsCase } from '../data/entities'
import {
  customsCaseCreateSchema,
  customsCaseApproveSchema,
  type CustomsCaseCreateInput,
  type CustomsCaseApproveInput,
} from '../data/validators'
import { emitCustomsDocumentsEvent } from '../events'

type CreateCaseResult = {
  caseId: string
}

function buildDefaultReference(): string {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)
  return `OLG-${stamp}`
}

const createCaseCommand: CommandHandler<CustomsCaseCreateInput, CreateCaseResult> = {
  id: 'customs_documents.cases.create',
  async execute(rawInput, ctx) {
    const input = customsCaseCreateSchema.parse(rawInput)
    if (ctx.auth?.tenantId && ctx.auth.tenantId !== input.tenantId) {
      throw new CrudHttpError(403, { error: 'Tenant scope mismatch' })
    }
    if (ctx.selectedOrganizationId && ctx.selectedOrganizationId !== input.organizationId) {
      throw new CrudHttpError(403, { error: 'Organization scope mismatch' })
    }

    const em = (ctx.container.resolve('em') as EntityManager).fork()
    const customsCase = em.create(CustomsCase, {
      tenantId: input.tenantId,
      organizationId: input.organizationId,
      reference: input.reference ?? buildDefaultReference(),
      sourceCountry: input.sourceCountry ?? null,
      destinationCountry: input.destinationCountry ?? null,
      currency: input.currency?.toUpperCase() ?? null,
    })
    em.persist(customsCase)
    await em.flush()

    await emitCustomsDocumentsEvent('customs_documents.case.created', {
      id: customsCase.id,
      tenantId: customsCase.tenantId,
      organizationId: customsCase.organizationId,
      reference: customsCase.reference,
    }, { persistent: true })

    return { caseId: customsCase.id }
  },
  buildLog: ({ input, result }) => ({
    actionLabel: 'Create customs case',
    resourceKind: 'customs_documents.case',
    resourceId: result.caseId,
    tenantId: input.tenantId,
    organizationId: input.organizationId,
    snapshotAfter: {
      id: result.caseId,
      reference: input.reference ?? null,
      sourceCountry: input.sourceCountry ?? null,
      destinationCountry: input.destinationCountry ?? null,
      currency: input.currency ?? null,
    },
  }),
}

registerCommand(createCaseCommand)

type ApproveCaseResult = {
  id: string
  status: 'approved'
}

const approveCaseCommand: CommandHandler<CustomsCaseApproveInput, ApproveCaseResult> = {
  id: 'customs_documents.cases.approve',
  async execute(rawInput, ctx) {
    const input = customsCaseApproveSchema.parse(rawInput)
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
    if (customsCase.status === 'approved') {
      throw new CrudHttpError(400, { error: 'Case is already approved' })
    }

    customsCase.status = 'approved'
    await em.flush()

    await emitCustomsDocumentsEvent('customs_documents.case.approved', {
      id: input.caseId,
      tenantId: input.tenantId,
      organizationId: input.organizationId,
      note: input.note ?? null,
    }, { persistent: true })

    return { id: input.caseId, status: 'approved' }
  },
  buildLog: ({ input, result }) => ({
    actionLabel: 'Approve customs case',
    resourceKind: 'customs_documents.case',
    resourceId: input.caseId,
    tenantId: input.tenantId,
    organizationId: input.organizationId,
    snapshotAfter: { status: result.status, note: input.note ?? null },
  }),
}

registerCommand(approveCaseCommand)
