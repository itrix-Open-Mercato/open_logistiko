import { detectDocumentType } from '../detector'

describe('detectDocumentType', () => {
  it('classifies a Bill of Lading by anchor keywords', () => {
    const result = detectDocumentType(
      'BILL OF LADING FOR OCEAN TRANSPORT\nPort of Loading: SHANGHAI\nPort of Discharge: GDANSK\nShipper: Seller Co',
    )
    expect(result.documentType).toBe('bill_of_lading')
    expect(result.confidence).toBeGreaterThan(0)
  })

  it('classifies an MBL by MBL anchor', () => {
    const result = detectDocumentType(
      'MBL COPY\nMaster Bill of Lading\nNotify Party: ABC Logistics\nVessel: MSC Athens',
    )
    expect(result.documentType).toBe('bill_of_lading')
  })

  it('classifies a B/L using B/L abbreviation', () => {
    const result = detectDocumentType(
      'B/L No: 263535317\nSCAC: MAEU\nCarrier: Maersk',
    )
    expect(result.documentType).toBe('bill_of_lading')
  })

  it('classifies a commercial invoice', () => {
    const result = detectDocumentType(
      'COMMERCIAL INVOICE\nInvoice No: INV-001\nInvoice Date: 2026-01-01\nUnit Price: USD 500\nSeller: Foo Co\nBuyer: Bar Ltd',
    )
    expect(result.documentType).toBe('commercial_invoice')
    expect(result.confidence).toBeGreaterThan(0)
  })

  it('classifies an invoice without "commercial" prefix', () => {
    const result = detectDocumentType(
      'Invoice No: FV/2026/001\nInvoice Date: 2026-03-15\nSeller: ABC Ltd\nPayment Terms: NET30',
    )
    expect(result.documentType).toBe('commercial_invoice')
  })

  it('classifies a packing list', () => {
    const result = detectDocumentType(
      'PACKING LIST\nNet Weight: 500 kg\nGross Weight: 520 kg\nCartons: 10',
    )
    expect(result.documentType).toBe('packing_list')
  })

  it('prefers commercial_invoice for combined invoice+packing list documents', () => {
    const result = detectDocumentType(
      'COMMERCIAL INVOICE & PACKING LIST\nInvoice No: INV-002\nInvoice Date: 2026-01-15\nNet Weight: 200 kg\nGross Weight: 210 kg\nCartons: 5\nSeller: X\nBuyer: Y',
    )
    expect(result.documentType).toBe('commercial_invoice')
  })

  it('classifies Chinese B/L using Chinese characters', () => {
    const result = detectDocumentType('提单\nB/L No: ABC123\nCarrier: COSCO')
    expect(result.documentType).toBe('bill_of_lading')
  })

  it('classifies Chinese invoice using Chinese characters', () => {
    const result = detectDocumentType('发票\nInvoice No: INV-ZH-001\nInvoice Date: 2026-01-01')
    expect(result.documentType).toBe('commercial_invoice')
  })

  it('returns null for AIS declarations (no anchor match)', () => {
    const result = detectDocumentType(
      'AIS DECLARATION\nCUSTOMS ENTRY FORM\nImporter Reference: AIS-20260101\nDeclarant: Customs Agent',
    )
    expect(result.documentType).toBeNull()
    expect(result.confidence).toBe(0)
  })

  it('returns null for unclassifiable content', () => {
    const result = detectDocumentType('warehouse receipt nothing here')
    expect(result.documentType).toBeNull()
    expect(result.confidence).toBe(0)
  })

  it('returns null for empty content', () => {
    const result = detectDocumentType('')
    expect(result.documentType).toBeNull()
  })
})
