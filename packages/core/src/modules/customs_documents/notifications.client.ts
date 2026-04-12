'use client'

import type { NotificationTypeDefinition } from '@open-mercato/shared/modules/notifications/types'

export const customsDocumentsNotificationTypes: NotificationTypeDefinition[] = [
  {
    type: 'customs_documents.case.review_required',
    module: 'customs_documents',
    titleKey: 'customs_documents.notifications.case.review_required.title',
    bodyKey: 'customs_documents.notifications.case.review_required.body',
    icon: 'alert-triangle',
    severity: 'warning',
    actions: [
      {
        id: 'view',
        labelKey: 'common.view',
        variant: 'outline',
        href: '/backend/customs-documents/{sourceEntityId}',
        icon: 'external-link',
      },
    ],
    linkHref: '/backend/customs-documents/{sourceEntityId}',
    expiresAfterHours: 168,
  },
]

export default customsDocumentsNotificationTypes
