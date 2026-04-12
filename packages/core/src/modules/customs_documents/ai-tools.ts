import { z } from 'zod'
import type { EntityManager } from '@mikro-orm/postgresql'
import type { AwilixContainer } from 'awilix'
import { findOneWithDecryption, findWithDecryption } from '@open-mercato/shared/lib/encryption/find'
import { CustomsCase, CustomsLineItem, CustomsHsDecision, CustomsDocument } from './data/entities'

type ToolContext = {
  tenantId: string | null
  organizationId: string | null
  userId: string | null
  container: AwilixContainer
  userFeatures: string[]
  isSuperAdmin: boolean
}

interface AiToolDefinition {
  name: string
  description: string
  inputSchema: z.ZodType
  requiredFeatures?: string[]
  handler: (input: never, ctx: ToolContext) => Promise<unknown>
}

// =============================================================================
// Helpers
// =============================================================================

function requireTenantContext(ctx: ToolContext): { tenantId: string; organizationId: string } {
  if (!ctx.tenantId || !ctx.organizationId) {
    throw new Error('Tenant context is required')
  }
  return { tenantId: ctx.tenantId, organizationId: ctx.organizationId }
}

// =============================================================================
// customs_documents_list_cases — Query cases with optional status filter
// =============================================================================

const listCasesTool = {
  name: 'customs_documents_list_cases',
  description:
    'List customs cases with optional filters by status. Returns id, reference, status, sourceCountry, destinationCountry, documentCount (approximate from lineItems count), and createdAt.',
  inputSchema: z.object({
    status: z
      .enum(['uploaded', 'processing', 'review_required', 'classified', 'approved', 'failed'])
      .optional(),
    limit: z.number().int().min(1).max(50).optional().default(10),
  }),
  requiredFeatures: ['customs_documents.view'],
  handler: async (
    input: { status?: string; limit?: number },
    ctx: ToolContext,
  ) => {
    const scope = requireTenantContext(ctx)
    const em = ctx.container.resolve<EntityManager>('em').fork()

    const where: Record<string, unknown> = {
      organizationId: scope.organizationId,
      tenantId: scope.tenantId,
      deletedAt: null,
    }

    if (input.status) {
      where.status = input.status
    }

    const cases = await findWithDecryption(
      em,
      CustomsCase,
      where,
      { orderBy: { createdAt: 'DESC' }, limit: input.limit },
      scope,
    )

    const caseIds = cases.map((c) => c.id)
    const lineItemCountMap = new Map<string, number>()

    if (caseIds.length > 0) {
      const lineItems = await findWithDecryption(
        em,
        CustomsLineItem,
        {
          caseId: { $in: caseIds },
          deletedAt: null,
        },
        undefined,
        scope,
      )
      for (const item of lineItems) {
        lineItemCountMap.set(item.caseId, (lineItemCountMap.get(item.caseId) ?? 0) + 1)
      }
    }

    const total = await em.count(CustomsCase, where)

    return {
      total,
      cases: cases.map((c) => ({
        id: c.id,
        reference: c.reference,
        status: c.status,
        sourceCountry: c.sourceCountry ?? null,
        destinationCountry: c.destinationCountry ?? null,
        documentCount: lineItemCountMap.get(c.id) ?? 0,
        createdAt: c.createdAt.toISOString(),
      })),
    }
  },
}

// =============================================================================
// customs_documents_get_case — Fetch case detail with documents and line items
// =============================================================================

const getCaseTool = {
  name: 'customs_documents_get_case',
  description:
    'Get full details of a customs case including its documents, line items with HS decisions, and consistency check summary.',
  inputSchema: z.object({
    caseId: z.string().uuid(),
  }),
  requiredFeatures: ['customs_documents.view'],
  handler: async (input: { caseId: string }, ctx: ToolContext) => {
    const scope = requireTenantContext(ctx)
    const em = ctx.container.resolve<EntityManager>('em').fork()

    const customsCase = await findOneWithDecryption(
      em,
      CustomsCase,
      {
        id: input.caseId,
        organizationId: scope.organizationId,
        tenantId: scope.tenantId,
        deletedAt: null,
      },
      undefined,
      scope,
    )

    if (!customsCase) {
      return { error: 'Case not found' }
    }

    const documents = await findWithDecryption(
      em,
      CustomsDocument,
      {
        caseId: customsCase.id,
        organizationId: scope.organizationId,
        tenantId: scope.tenantId,
        deletedAt: null,
      },
      { orderBy: { createdAt: 'ASC' } },
      scope,
    )

    const lineItems = await findWithDecryption(
      em,
      CustomsLineItem,
      {
        caseId: customsCase.id,
        organizationId: scope.organizationId,
        tenantId: scope.tenantId,
        deletedAt: null,
      },
      { orderBy: { createdAt: 'ASC' } },
      scope,
    )

    const lineItemIds = lineItems.map((li) => li.id)
    const latestDecisionMap = new Map<string, CustomsHsDecision>()

    if (lineItemIds.length > 0) {
      const decisions = await findWithDecryption(
        em,
        CustomsHsDecision,
        {
          lineItemId: { $in: lineItemIds },
          organizationId: scope.organizationId,
          tenantId: scope.tenantId,
          deletedAt: null,
        },
        { orderBy: { createdAt: 'DESC' } },
        scope,
      )
      for (const decision of decisions) {
        if (!latestDecisionMap.has(decision.lineItemId)) {
          latestDecisionMap.set(decision.lineItemId, decision)
        }
      }
    }

    return {
      case: {
        id: customsCase.id,
        reference: customsCase.reference,
        status: customsCase.status,
        sourceCountry: customsCase.sourceCountry ?? null,
        destinationCountry: customsCase.destinationCountry ?? null,
        currency: customsCase.currency ?? null,
        finalConfidence: customsCase.finalConfidence ?? null,
        createdAt: customsCase.createdAt.toISOString(),
        updatedAt: customsCase.updatedAt.toISOString(),
      },
      documents: {
        count: documents.length,
        items: documents.map((d) => ({
          id: d.id,
          kind: d.kind,
          status: d.status,
          fileName: d.fileName ?? null,
        })),
      },
      lineItems: lineItems.map((li) => {
        const decision = latestDecisionMap.get(li.id)
        return {
          id: li.id,
          description: li.description,
          status: li.status,
          selectedHsCode: decision?.selectedHsCode ?? null,
          confidenceBand: decision?.confidenceBand ?? null,
        }
      }),
    }
  },
}

// =============================================================================
// customs_documents_search_by_hs — Search line items by HS code prefix
// =============================================================================

const searchByHsTool = {
  name: 'customs_documents_search_by_hs',
  description:
    'Search line items that have been classified with a specific HS code prefix. Useful for auditing classification decisions.',
  inputSchema: z.object({
    hsCodePrefix: z
      .string()
      .min(4)
      .max(14)
      .describe('HS code or prefix to search, e.g. "8701" or "8701211000"'),
    limit: z.number().int().min(1).max(50).optional().default(20),
  }),
  requiredFeatures: ['customs_documents.view'],
  handler: async (input: { hsCodePrefix: string; limit?: number }, ctx: ToolContext) => {
    const scope = requireTenantContext(ctx)
    const em = ctx.container.resolve<EntityManager>('em').fork()

    const decisions = await findWithDecryption(
      em,
      CustomsHsDecision,
      {
        selectedHsCode: { $like: `${input.hsCodePrefix}%` },
        organizationId: scope.organizationId,
        tenantId: scope.tenantId,
        deletedAt: null,
      },
      { orderBy: { createdAt: 'DESC' }, limit: input.limit },
      scope,
    )

    const lineItemIds = [...new Set(decisions.map((d) => d.lineItemId))]
    const lineItemMap = new Map<string, CustomsLineItem>()

    if (lineItemIds.length > 0) {
      const lineItems = await findWithDecryption(
        em,
        CustomsLineItem,
        {
          id: { $in: lineItemIds },
          organizationId: scope.organizationId,
          tenantId: scope.tenantId,
          deletedAt: null,
        },
        undefined,
        scope,
      )
      for (const li of lineItems) {
        lineItemMap.set(li.id, li)
      }
    }

    const total = await em.count(CustomsHsDecision, {
      selectedHsCode: { $like: `${input.hsCodePrefix}%` },
      organizationId: scope.organizationId,
      tenantId: scope.tenantId,
      deletedAt: null,
    })

    return {
      total,
      items: decisions.map((d) => {
        const lineItem = lineItemMap.get(d.lineItemId)
        return {
          hsCode: d.selectedHsCode,
          description: d.selectedDescription ?? null,
          lineItemDescription: lineItem?.description ?? null,
          caseId: d.caseId,
          confidenceBand: d.confidenceBand,
          decidedAt: d.createdAt.toISOString(),
        }
      }),
    }
  },
}

// =============================================================================
// Export
// =============================================================================

/**
 * All AI tools exported by the customs_documents module.
 * Discovered by ai-assistant module's generator.
 */
export const aiTools: AiToolDefinition[] = [listCasesTool, getCaseTool, searchByHsTool]

export default aiTools
