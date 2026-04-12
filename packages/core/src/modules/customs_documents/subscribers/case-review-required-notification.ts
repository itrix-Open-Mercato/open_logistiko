import { resolveNotificationService } from '../../notifications/lib/notificationService'
import { buildFeatureNotificationFromType } from '../../notifications/lib/notificationBuilder'
import { notificationTypes } from '../notifications'

export const metadata = {
  event: 'customs_documents.case.consistency_checked',
  persistent: true,
  id: 'customs-documents-case-review-required-notification',
}

type ConsistencyCheckedPayload = {
  id: string
  reference: string
  status: string
  tenantId: string
  organizationId: string
}

type ResolverContext = {
  resolve: <T = unknown>(name: string) => T
}

export default async function handler(payload: ConsistencyCheckedPayload, ctx: ResolverContext) {
  if (payload.status !== 'review_required') return

  try {
    const notificationService = resolveNotificationService(ctx)
    const typeDef = notificationTypes.find((type) => type.type === 'customs_documents.case.review_required')
    if (!typeDef) return

    const notificationInput = buildFeatureNotificationFromType(typeDef, {
      requiredFeature: 'customs_documents.view',
      bodyVariables: { reference: payload.reference },
      sourceEntityType: 'customs_documents:customs_case',
      sourceEntityId: payload.id,
      linkHref: `/backend/customs-documents/${payload.id}`,
    })

    await notificationService.createForFeature(notificationInput, {
      tenantId: payload.tenantId,
      organizationId: payload.organizationId ?? null,
    })
  } catch (err) {
    console.error('[customs-documents:case-review-required-notification] Failed to create notification:', err)
  }
}
