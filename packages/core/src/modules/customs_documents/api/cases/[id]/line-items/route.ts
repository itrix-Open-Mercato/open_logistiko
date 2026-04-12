import type { CommandBus } from '@open-mercato/shared/lib/commands/command-bus'
import type { OpenApiRouteDoc } from '@open-mercato/shared/lib/openapi'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { findWithDecryption, findOneWithDecryption } from '@open-mercato/shared/lib/encryption/find'
import {
  runCrudMutationGuardAfterSuccess,
  validateCrudMutationGuard,
} from '@open-mercato/shared/lib/crud/mutation-guard'
import { CustomsHsDecision, CustomsLineItem } from '../../../../data/entities'
import {
  customsLineItemCreateRequestSchema,
  customsLineItemListResponseSchema,
  customsLineItemResponseSchema,
  errorResponseSchema,
  type CustomsLineItemCreateInput,
} from '../../../../data/validators'
import { createCustomsDocumentsOpenApi } from '../../../openapi'
import {
  handleCustomsDocumentsRouteError,
  resolveCustomsDocumentsRouteContext,
  serializeLineItem,
} from '../../../../lib/routeHelpers'

export const metadata = {
  GET: { requireAuth: true, requireFeatures: ['customs_documents.view'] },
  POST: { requireAuth: true, requireFeatures: ['customs_documents.manage'] },
}

const paramsSchema = z.object({
  id: z.string().uuid(),
})

export async function GET(req: Request, ctxParams: { params: Promise<{ id: string }> | { id: string } }) {
  try {
    const ctx = await resolveCustomsDocumentsRouteContext(req)
    const params = paramsSchema.parse(await ctxParams.params)
    const items = await findWithDecryption(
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
    const decisions = items.length
      ? await findWithDecryption(
          ctx.em,
          CustomsHsDecision,
          {
            lineItemId: { $in: items.map((item) => item.id) },
            tenantId: ctx.tenantId,
            organizationId: ctx.organizationId,
            deletedAt: null,
          },
          { orderBy: { createdAt: 'desc' } },
          ctx.scope,
        )
      : []
    const decisionByLineItem = new Map<string, CustomsHsDecision>()
    for (const decision of decisions) {
      if (!decisionByLineItem.has(decision.lineItemId)) {
        decisionByLineItem.set(decision.lineItemId, decision)
      }
    }
    return NextResponse.json({ items: items.map((item) => serializeLineItem(item, decisionByLineItem.get(item.id) ?? null)) })
  } catch (error) {
    return handleCustomsDocumentsRouteError(error, 'line_items.list')
  }
}

export async function POST(req: Request, ctxParams: { params: Promise<{ id: string }> | { id: string } }) {
  try {
    const ctx = await resolveCustomsDocumentsRouteContext(req)
    const params = paramsSchema.parse(await ctxParams.params)
    const body = customsLineItemCreateRequestSchema.parse(await req.json())
    const input: CustomsLineItemCreateInput = {
      ...body,
      caseId: params.id,
      tenantId: ctx.tenantId,
      organizationId: ctx.organizationId,
    }
    const guardResult = await validateCrudMutationGuard(ctx.container, {
      tenantId: ctx.tenantId,
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      resourceKind: 'customs_documents.line_item',
      resourceId: params.id,
      operation: 'create',
      requestMethod: req.method,
      requestHeaders: req.headers,
      mutationPayload: input,
    })
    if (guardResult && !guardResult.ok) {
      return NextResponse.json(guardResult.body, { status: guardResult.status })
    }

    const commandBus = ctx.container.resolve('commandBus') as CommandBus
    const { result } = await commandBus.execute<CustomsLineItemCreateInput, { lineItemId: string; caseId: string }>(
      'customs_documents.line_items.create',
      {
        input,
        ctx: {
          container: ctx.container,
          auth: ctx.auth,
          organizationScope: null,
          selectedOrganizationId: ctx.organizationId,
          organizationIds: [ctx.organizationId],
          request: req,
        },
      },
    )

    if (guardResult?.ok && guardResult.shouldRunAfterSuccess) {
      await runCrudMutationGuardAfterSuccess(ctx.container, {
        tenantId: ctx.tenantId,
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        resourceKind: 'customs_documents.line_item',
        resourceId: result.lineItemId,
        operation: 'create',
        requestMethod: req.method,
        requestHeaders: req.headers,
        metadata: guardResult.metadata ?? null,
      })
    }

    const lineItem = await findOneWithDecryption(
      ctx.em,
      CustomsLineItem,
      {
        id: result.lineItemId,
        tenantId: ctx.tenantId,
        organizationId: ctx.organizationId,
        deletedAt: null,
      },
      undefined,
      ctx.scope,
    )
    if (!lineItem) return NextResponse.json({ error: 'Line item not found after creation' }, { status: 500 })
    return NextResponse.json(serializeLineItem(lineItem, null), { status: 201 })
  } catch (error) {
    return handleCustomsDocumentsRouteError(error, 'line_items.create')
  }
}

export const openApi: OpenApiRouteDoc = createCustomsDocumentsOpenApi({
  GET: {
    summary: 'List customs case line items',
    pathParams: paramsSchema,
    responses: [
      { status: 200, description: 'Customs line items', schema: customsLineItemListResponseSchema },
    ],
    errors: [
      { status: 401, description: 'Authentication required', schema: errorResponseSchema },
    ],
  },
  POST: {
    summary: 'Add a line item manually to a customs case',
    pathParams: paramsSchema,
    requestBody: { schema: customsLineItemCreateRequestSchema },
    responses: [
      { status: 201, description: 'Line item created', schema: customsLineItemResponseSchema },
    ],
    errors: [
      { status: 400, description: 'Validation failed', schema: errorResponseSchema },
      { status: 401, description: 'Authentication required', schema: errorResponseSchema },
      { status: 403, description: 'Forbidden', schema: errorResponseSchema },
      { status: 404, description: 'Customs case not found', schema: errorResponseSchema },
    ],
  },
})
