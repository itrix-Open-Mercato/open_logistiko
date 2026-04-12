import type {
  SearchModuleConfig,
  SearchBuildContext,
  SearchResultPresenter,
  SearchIndexSource,
} from '@open-mercato/shared/modules/search'
import type { TranslateFn } from '@open-mercato/shared/lib/i18n/context'
import { resolveTranslations } from '@open-mercato/shared/lib/i18n/server'

function pickString(...candidates: Array<unknown>): string | null {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const trimmed = candidate.trim()
    if (trimmed.length > 0) return trimmed
  }
  return null
}

function snippet(value: unknown, max = 140): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed.length) return undefined
  if (trimmed.length <= max) return trimmed
  return `${trimmed.slice(0, max - 3)}...`
}

function appendLine(lines: string[], label: string, value: unknown) {
  if (value === null || value === undefined) return
  const text = Array.isArray(value)
    ? value.map((item) => (item === null || item === undefined ? '' : String(item))).filter(Boolean).join(', ')
    : (typeof value === 'object' ? JSON.stringify(value) : String(value))
  if (!text.trim()) return
  lines.push(`${label}: ${text}`)
}

function appendCustomFieldLines(lines: string[], customFields: Record<string, unknown>) {
  for (const [key, value] of Object.entries(customFields)) {
    if (value === null || value === undefined) continue
    appendLine(lines, key.replace(/^cf:/, ''), value)
  }
}

function formatSubtitle(...parts: Array<unknown>): string | undefined {
  const text = parts
    .map((part) => (part === null || part === undefined ? '' : String(part)))
    .map((part) => part.trim())
    .filter(Boolean)
  if (text.length === 0) return undefined
  return text.join(' · ')
}

function buildCustomsCasePresenter(
  t: TranslateFn,
  record: Record<string, unknown>,
): SearchResultPresenter {
  const title =
    pickString(record.reference, record.id) ??
    t('customs_documents.search.badge.customsCase', 'Customs Case')
  const statusText = snippet(record.status)
  const sourceCountry = record.source_country ?? record.sourceCountry
  const destinationCountry = record.destination_country ?? record.destinationCountry
  return {
    title: String(title),
    subtitle: formatSubtitle(statusText, sourceCountry, destinationCountry),
    icon: 'file-check',
    badge: t('customs_documents.search.badge.customsCase', 'Customs Case'),
  }
}

function buildCustomsLineItemPresenter(
  t: TranslateFn,
  record: Record<string, unknown>,
): SearchResultPresenter {
  const title =
    pickString(record.description, record.id) ??
    t('customs_documents.search.badge.lineItem', 'Line Item')
  const statusText = snippet(record.status)
  const hsCode = record.invoice_hs_code ?? record.invoiceHsCode
  return {
    title: String(title),
    subtitle: formatSubtitle(statusText, hsCode),
    icon: 'package',
    badge: t('customs_documents.search.badge.lineItem', 'Line Item'),
  }
}

function buildIndexSource(
  ctx: SearchBuildContext,
  presenter: SearchResultPresenter,
  lines: string[],
): SearchIndexSource | null {
  appendCustomFieldLines(lines, ctx.customFields)
  if (!lines.length) return null
  return {
    text: lines,
    presenter,
    checksumSource: { record: ctx.record, customFields: ctx.customFields },
  }
}

export const searchConfig: SearchModuleConfig = {
  entities: [
    {
      entityId: 'customs_documents:customs_case',
      enabled: true,
      priority: 6,
      buildSource: async (ctx) => {
        const { t } = await resolveTranslations()
        const record = ctx.record
        const lines: string[] = []
        appendLine(lines, 'Reference', record.reference)
        appendLine(lines, 'Status', record.status)
        appendLine(lines, 'Source Country', record.source_country ?? record.sourceCountry)
        appendLine(lines, 'Destination Country', record.destination_country ?? record.destinationCountry)
        appendLine(lines, 'Currency', record.currency)
        return buildIndexSource(ctx, buildCustomsCasePresenter(t, record), lines)
      },
      formatResult: async (ctx) => {
        const { t } = await resolveTranslations()
        return buildCustomsCasePresenter(t, ctx.record)
      },
      resolveUrl: async (ctx) => `/backend/customs-documents/${encodeURIComponent(String(ctx.record.id))}`,
      fieldPolicy: {
        searchable: ['reference', 'status', 'source_country', 'destination_country', 'currency'],
      },
    },
    {
      entityId: 'customs_documents:customs_line_item',
      enabled: true,
      priority: 5,
      buildSource: async (ctx) => {
        const { t } = await resolveTranslations()
        const record = ctx.record
        const lines: string[] = []
        appendLine(lines, 'Description', record.description)
        appendLine(lines, 'HS Code', record.invoice_hs_code ?? record.invoiceHsCode)
        appendLine(lines, 'Status', record.status)
        appendLine(lines, 'Quantity', record.quantity)
        return buildIndexSource(ctx, buildCustomsLineItemPresenter(t, record), lines)
      },
      formatResult: async (ctx) => {
        const { t } = await resolveTranslations()
        return buildCustomsLineItemPresenter(t, ctx.record)
      },
      resolveUrl: async (ctx) => {
        const caseId = ctx.record.case_id ?? ctx.record.caseId
        return `/backend/customs-documents/${encodeURIComponent(String(caseId))}`
      },
      fieldPolicy: {
        searchable: ['description', 'invoice_hs_code', 'status'],
      },
    },
  ],
}

export default searchConfig
export const config = searchConfig
