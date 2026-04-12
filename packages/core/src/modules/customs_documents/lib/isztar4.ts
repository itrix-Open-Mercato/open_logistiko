import { normalizeHsCode } from './hsCandidates'

const DEFAULT_BASE_URL = 'https://ext-isztar4.mf.gov.pl/tariff/rest'
const DEFAULT_TIMEOUT_MS = 8000

export type Isztar4MeasureSummary = {
  measureCount: number
  taxCount: number
  dutyExpressions: string[]
  supplementaryUnits: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function collectStrings(value: unknown, keyPattern: RegExp, output: Set<string>): void {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((item) => collectStrings(item, keyPattern, output))
    return
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === 'string' && keyPattern.test(key) && item.trim().length > 0) {
      output.add(item.trim())
    } else if (item && typeof item === 'object') {
      collectStrings(item, keyPattern, output)
    }
  }
}

function parseJsonObject(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function extractIsztar4ErrorMessage(raw: Record<string, unknown> | null, fallback: string): string {
  const errors = Array.isArray(raw?.errors) ? raw.errors : []
  const firstError = errors.find(isRecord)
  const reason = typeof firstError?.['error-reason'] === 'string' ? firstError['error-reason'] : null
  const result = typeof firstError?.['error-result'] === 'string' ? firstError['error-result'] : null
  if (reason && result) return `${result}: ${reason}`
  if (reason) return reason
  return fallback
}

export function summarizeIsztar4Measures(raw: Record<string, unknown>): Isztar4MeasureSummary {
  const dutyExpressions = new Set<string>()
  const supplementaryUnits = new Set<string>()
  collectStrings(raw, /duty|expression|measureType|description/i, dutyExpressions)
  collectStrings(raw, /supplementaryUnit|unit/i, supplementaryUnits)
  const measures = Array.isArray(raw.measures)
    ? raw.measures
    : Array.isArray(raw.goodsNomenclatureMeasures)
      ? raw.goodsNomenclatureMeasures
      : Array.isArray(raw.tariffMeasures)
        ? raw.tariffMeasures
        : []
  const taxes = Array.isArray(raw.taxes) ? raw.taxes : []
  return {
    measureCount: measures.length,
    taxCount: taxes.length,
    dutyExpressions: Array.from(dutyExpressions).slice(0, 12),
    supplementaryUnits: Array.from(supplementaryUnits).slice(0, 12),
  }
}

export async function fetchIsztar4Measures(input: {
  hsCode: string
  date: string
  language: 'PL' | 'EN'
  timeoutMs?: number
}): Promise<{ raw: Record<string, unknown>; summary: Isztar4MeasureSummary }> {
  const url = new URL(`${process.env.ISZTAR4_BASE_URL ?? DEFAULT_BASE_URL}/goods-nomenclature/measures`)
  url.searchParams.set('nomenclatureCode', normalizeHsCode(input.hsCode))
  url.searchParams.set('date', input.date)
  url.searchParams.set('language', input.language)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), input.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  try {
    const response = await fetch(url, { headers: { accept: '*/*' }, signal: controller.signal })
    const responseText = await response.text()
    const raw = parseJsonObject(responseText)
    if (!response.ok) {
      const message = extractIsztar4ErrorMessage(raw, `ISZTAR4 measures request failed with status ${response.status}`)
      throw new Error(`ISZTAR4 measures request failed with status ${response.status}: ${message}`)
    }
    const payload = raw ?? {}
    return { raw: payload, summary: summarizeIsztar4Measures(payload) }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('ISZTAR4 measures request timed out')
    }
    throw error
  } finally {
    clearTimeout(timeout)
  }
}
