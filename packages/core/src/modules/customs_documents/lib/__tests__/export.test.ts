import { buildCustomsCaseExportCsv } from '../export'

const customsCase = {
  id: 'case-1',
  reference: 'LOG-2026-001',
  status: 'review_required' as const,
  sourceCountry: 'CN',
  destinationCountry: 'PL',
  currency: 'USD',
}

describe('customs document export', () => {
  it('builds a WinSAD-ready transcription CSV with semicolon delimiter and review fields', () => {
    const csv = buildCustomsCaseExportCsv('winsad', {
      customsCase,
      lineItems: [{
        id: 'line-1',
        description: 'SITRAK C7H 4x2 TRACTOR',
        quantity: '1',
        grossWeightKg: '17800',
        netWeightKg: '17000',
        invoiceHsCode: null,
        status: 'classified',
      }],
      decisionByLineItem: new Map([['line-1', {
        selectedHsCode: '8701211000',
        selectedDescription: 'New road tractors for semi-trailers',
        confidenceScore: '95',
        confidenceBand: 'high',
        note: 'QA accepted',
      }]]),
    })

    expect(csv.charCodeAt(0)).toBe(0xFEFF)
    expect(csv).toContain('"sep=;"')
    expect(csv).toContain('"Kod HS/CN wybrany"')
    expect(csv).toContain('"Wymaga weryfikacji"')
    expect(csv).toContain('"LOG-2026-001";"review_required";"CN";"PL";"USD"')
    expect(csv).toContain('"8701211000";"New road tractors for semi-trailers";"high";"95";"NIE";"QA accepted"')
  })

  it('marks rows without a selected HS code for review', () => {
    const csv = buildCustomsCaseExportCsv('winsad', {
      customsCase,
      lineItems: [{
        id: 'line-2',
        description: 'SITRAK C7H 6x4 GRAIN CHASSIS',
        quantity: '1',
        grossWeightKg: null,
        netWeightKg: null,
        invoiceHsCode: null,
        status: 'candidates_ready',
      }],
      decisionByLineItem: new Map(),
    })

    expect(csv).toContain('"TAK - brak wybranego kodu HS"')
  })

  it('neutralizes CSV formulas and flattens line breaks', () => {
    const csv = buildCustomsCaseExportCsv('winsad', {
      customsCase: {
        ...customsCase,
        reference: '=cmd',
      },
      lineItems: [{
        id: 'line-3',
        description: '@SUM(1,1)\ntractor',
        quantity: null,
        grossWeightKg: null,
        netWeightKg: null,
        invoiceHsCode: null,
        status: 'candidates_ready',
      }],
      decisionByLineItem: new Map(),
    })

    expect(csv).toContain('"\'=cmd"')
    expect(csv).toContain('"\'@SUM(1,1) tractor"')
  })

  it('keeps a technical CSV format for machine-oriented integrations', () => {
    const csv = buildCustomsCaseExportCsv('technical', {
      customsCase,
      lineItems: [{
        id: 'line-4',
        description: 'TYRES 33 00/R51',
        quantity: '24',
        grossWeightKg: null,
        netWeightKg: null,
        invoiceHsCode: '401180',
        status: 'classified',
      }],
      decisionByLineItem: new Map([['line-4', {
        selectedHsCode: '4011800000',
        selectedDescription: 'Industrial tyres',
        confidenceScore: '90',
        confidenceBand: 'high',
        note: null,
      }]]),
    })

    expect(csv).toContain('"line_item_id","description"')
    expect(csv).toContain('"4011800000"')
    expect(csv.startsWith('\uFEFF')).toBe(false)
  })
})
