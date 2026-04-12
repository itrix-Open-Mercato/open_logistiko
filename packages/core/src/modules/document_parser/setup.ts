import type { ModuleSetupConfig } from '@open-mercato/shared/modules/setup'

export const setup: ModuleSetupConfig = {
  defaultRoleFeatures: {
    superadmin: ['document_parser.*'],
    admin: ['document_parser.*'],
    employee: ['document_parser.view'],
  },
}

export default setup
