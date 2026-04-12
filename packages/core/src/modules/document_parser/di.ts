import { asValue } from 'awilix'
import type { AppContainer } from '@open-mercato/shared/lib/di/container'
import { createDocumentParserPipeline } from './lib/pipeline'

export function register(container: AppContainer) {
  const documentParserService = createDocumentParserPipeline()
  container.register({
    documentParserService: asValue(documentParserService),
  })
}
