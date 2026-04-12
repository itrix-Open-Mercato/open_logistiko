import type { OpenApiRouteDoc } from '@open-mercato/shared/lib/openapi'
import { z } from 'zod'
import { CrudHttpError } from '@open-mercato/shared/lib/crud/errors'
import { findOneWithDecryption, findWithDecryption } from '@open-mercato/shared/lib/encryption/find'
import { CustomsCase, CustomsHsDecision, CustomsLineItem } from '../../../../data/entities'
import { errorResponseSchema } from '../../../../data/validators'
import { buildCustomsCaseExportCsv, type CustomsExportFormat } from '../../../../lib/export'
import { createCustomsDocumentsOpenApi } from '../../../openapi'
import { handleCustomsDocumentsRouteError, resolveCustomsDocumentsRouteContext } from '../../../../lib/routeHelpers'

export const metadata = {
  GET: { requireAuth: true, requireFeatures: ['customs_documents.view'] },
}

const paramsSchema = z.object({
  id: z.string().uuid(),
})

const querySchema = z.object({
  format: z.enum(['winsad', 'technical']).default('winsad'),
})

export async function GET(req: Request, ctxParams: { params: Promise<{ id: string }> | { id: string } }) {
  try {
    const ctx = await resolveCustomsDocumentsRouteContext(req)
    const params = paramsSchema.parse(await ctxParams.params)
    const query = querySchema.parse(Object.fromEntries(new URL(req.url).searchParams.entries()))
    const customsCase = await findOneWithDecryption(
      ctx.em,
      CustomsCase,
      {
        id: params.id,
        tenantId: ctx.tenantId,
        organizationId: ctx.organizationId,
        deletedAt: null,
      },
      undefined,
      ctx.scope,
    )
    if (!customsCase) {
      throw new CrudHttpError(404, { error: 'Customs case not found' })
    }
    const lineItems = await findWithDecryption(
      ctx.em,
      CustomsLineItem,
      {
        caseId: params.id,
        tenantId: ctx.tenantId,
        organizationId: ctx.organizationId,
        deletedAt: null,
      },
      { orderBy: { createdAt: 'asc' } },
      ctx.scope,
    )
    const decisions = lineItems.length
      ? await findWithDecryption(
          ctx.em,
          CustomsHsDecision,
          {
            lineItemId: { $in: lineItems.map((item) => item.id) },
            tenantId: ctx.tenantId,
            organizationId: ctx.organizationId,
            deletedAt: null,
          },
          { orderBy: { createdAt: 'desc' } },
          ctx.scope,
        )
      : []
    const latestDecisionByLineItem = new Map<string, CustomsHsDecision>()
    for (const decision of decisions) {
      if (!latestDecisionByLineItem.has(decision.lineItemId)) {
        latestDecisionByLineItem.set(decision.lineItemId, decision)
      }
    }
    const format = query.format as CustomsExportFormat
    const csv = buildCustomsCaseExportCsv(format, {
      customsCase,
      lineItems,
      decisionByLineItem: latestDecisionByLineItem,
    })
    const fileSuffix = format === 'technical' ? 'hs-technical' : 'winsad'
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="customs-case-${params.id}-${fileSuffix}.csv"`,
      },
    })
  } catch (error) {
    return handleCustomsDocumentsRouteError(error, 'cases.export')
  }
}

export const openApi: OpenApiRouteDoc = createCustomsDocumentsOpenApi({
  GET: {
    summary: 'Export customs case HS decisions as CSV',
    pathParams: paramsSchema,
    query: querySchema,
    responses: [
      { status: 200, description: 'CSV export with line items and selected HS decisions' },
    ],
    errors: [
      { status: 401, description: 'Authentication required', schema: errorResponseSchema },
      { status: 404, description: 'Customs case not found', schema: errorResponseSchema },
    ],
  },
})
