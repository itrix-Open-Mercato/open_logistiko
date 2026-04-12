import type { CommandBus } from '@open-mercato/shared/lib/commands/command-bus'
import type { OpenApiRouteDoc } from '@open-mercato/shared/lib/openapi'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import {
  runCrudMutationGuardAfterSuccess,
  validateCrudMutationGuard,
} from '@open-mercato/shared/lib/crud/mutation-guard'
import {
  customsCaseApproveSchema,
  customsCaseApproveResponseSchema,
  errorResponseSchema,
  type CustomsCaseApproveInput,
} from '../../../../data/validators'
import { createCustomsDocumentsOpenApi } from '../../../openapi'
import {
  handleCustomsDocumentsRouteError,
  resolveCustomsDocumentsRouteContext,
} from '../../../../lib/routeHelpers'

export const metadata = {
  POST: { requireAuth: true, requireFeatures: ['customs_documents.manage'] },
}

const paramsSchema = z.object({
  id: z.string().uuid(),
})

export async function POST(req: Request, ctxParams: { params: Promise<{ id: string }> | { id: string } }) {
  try {
    const ctx = await resolveCustomsDocumentsRouteContext(req)
    const params = paramsSchema.parse(await ctxParams.params)
    const body = await req.json().catch(() => ({}))
    const input: CustomsCaseApproveInput = customsCaseApproveSchema.parse({
      caseId: params.id,
      tenantId: ctx.tenantId,
      organizationId: ctx.organizationId,
      note: body.note,
    })
    const guardResult = await validateCrudMutationGuard(ctx.container, {
      tenantId: ctx.tenantId,
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      resourceKind: 'customs_documents.case',
      resourceId: params.id,
      operation: 'custom',
      requestMethod: req.method,
      requestHeaders: req.headers,
      mutationPayload: input,
    })
    if (guardResult && !guardResult.ok) {
      return NextResponse.json(guardResult.body, { status: guardResult.status })
    }

    const commandBus = ctx.container.resolve('commandBus') as CommandBus
    const { result } = await commandBus.execute<CustomsCaseApproveInput, { id: string; status: 'approved' }>(
      'customs_documents.cases.approve',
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
        resourceKind: 'customs_documents.case',
        resourceId: params.id,
        operation: 'custom',
        requestMethod: req.method,
        requestHeaders: req.headers,
        metadata: guardResult.metadata ?? null,
      })
    }

    return NextResponse.json({ id: result.id, status: result.status })
  } catch (error) {
    return handleCustomsDocumentsRouteError(error, 'cases.approve')
  }
}

export const openApi: OpenApiRouteDoc = createCustomsDocumentsOpenApi({
  POST: {
    summary: 'Approve a customs case',
    description: 'Officer override to mark the case as approved regardless of current status.',
    pathParams: paramsSchema,
    responses: [
      { status: 200, description: 'Case approved', schema: customsCaseApproveResponseSchema },
    ],
    errors: [
      { status: 400, description: 'Case already approved', schema: errorResponseSchema },
      { status: 401, description: 'Authentication required', schema: errorResponseSchema },
      { status: 403, description: 'Forbidden', schema: errorResponseSchema },
      { status: 404, description: 'Customs case not found', schema: errorResponseSchema },
    ],
  },
})
