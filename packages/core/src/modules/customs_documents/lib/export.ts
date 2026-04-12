import type { CustomsCase, CustomsHsDecision, CustomsLineItem } from '../data/entities'

export type CustomsExportFormat = 'winsad' | 'technical'
type CustomsExportDecision = Pick<CustomsHsDecision, 'selectedHsCode' | 'selectedDescription' | 'confidenceScore' | 'confidenceBand' | 'note'>

export type CustomsExportInput = {
  customsCase: Pick<CustomsCase, 'id' | 'reference' | 'status' | 'sourceCountry' | 'destinationCountry' | 'currency'>
  lineItems: Array<Pick<CustomsLineItem, 'id' | 'description' | 'quantity' | 'grossWeightKg' | 'netWeightKg' | 'invoiceHsCode' | 'status'>>
  decisionByLineItem: Map<string, CustomsExportDecision>
}

const UTF8_BOM = '\uFEFF'

function sanitizeCsvValue(value: string | null | undefined): string {
  const normalized = (value ?? '').replace(/\r?\n/g, ' ').trim()
  return /^[=+\-@]/.test(normalized) ? `'${normalized}` : normalized
}

function csvCell(value: string | number | null | undefined): string {
  const normalized = sanitizeCsvValue(value === null || value === undefined ? '' : String(value))
  return `"${normalized.replace(/"/g, '""')}"`
}

function stringifyCsv(rows: Array<Array<string | number | null | undefined>>, delimiter: ',' | ';'): string {
  return `${rows.map((row) => row.map(csvCell).join(delimiter)).join('\n')}\n`
}

function requiresReview(lineItem: CustomsExportInput['lineItems'][number], decision: CustomsExportDecision | undefined): string {
  if (!decision) return 'TAK - brak wybranego kodu HS'
  if (decision.confidenceBand === 'low') return 'TAK - niska pewnosc'
  if (lineItem.status !== 'classified') return 'TAK - pozycja niezamknieta'
  return 'NIE'
}

export function buildTechnicalHsCsv(input: CustomsExportInput): string {
  const rows = [
    ['line_item_id', 'description', 'quantity', 'gross_weight_kg', 'net_weight_kg', 'invoice_hs_code', 'selected_hs_code', 'confidence_band', 'confidence_score', 'selected_description'],
    ...input.lineItems.map((item) => {
      const decision = input.decisionByLineItem.get(item.id)
      return [
        item.id,
        item.description,
        item.quantity ?? '',
        item.grossWeightKg ?? '',
        item.netWeightKg ?? '',
        item.invoiceHsCode ?? '',
        decision?.selectedHsCode ?? '',
        decision?.confidenceBand ?? '',
        decision?.confidenceScore ?? '',
        decision?.selectedDescription ?? '',
      ]
    }),
  ]
  return stringifyCsv(rows, ',')
}

export function buildWinsadTranscriptionCsv(input: CustomsExportInput): string {
  const rows = [
    ['sep=;'],
    [
      'Lp',
      'Sprawa',
      'Status sprawy',
      'Kraj pochodzenia',
      'Kraj przeznaczenia',
      'Waluta',
      'Opis towaru z dokumentu',
      'Ilosc',
      'Masa brutto kg',
      'Masa netto kg',
      'HS z faktury',
      'Kod HS/CN wybrany',
      'Opis wybranego HS/CN',
      'Poziom pewnosci',
      'Wynik pewnosci',
      'Wymaga weryfikacji',
      'Notatka agenta',
      'ID pozycji',
    ],
    ...input.lineItems.map((item, index) => {
      const decision = input.decisionByLineItem.get(item.id)
      return [
        index + 1,
        input.customsCase.reference,
        input.customsCase.status,
        input.customsCase.sourceCountry ?? '',
        input.customsCase.destinationCountry ?? '',
        input.customsCase.currency ?? '',
        item.description,
        item.quantity ?? '',
        item.grossWeightKg ?? '',
        item.netWeightKg ?? '',
        item.invoiceHsCode ?? '',
        decision?.selectedHsCode ?? '',
        decision?.selectedDescription ?? '',
        decision?.confidenceBand ?? '',
        decision?.confidenceScore ?? '',
        requiresReview(item, decision),
        decision?.note ?? '',
        item.id,
      ]
    }),
  ]
  return `${UTF8_BOM}${stringifyCsv(rows, ';')}`
}

export function buildCustomsCaseExportCsv(format: CustomsExportFormat, input: CustomsExportInput): string {
  return format === 'technical' ? buildTechnicalHsCsv(input) : buildWinsadTranscriptionCsv(input)
}
