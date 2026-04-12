import {
  classifyCustomsDocumentFileName,
  groupCustomsDocumentFiles,
  resolveCustomsDocumentBatchKey,
  type CustomsBatchDocumentHint,
} from '../batchDocuments'
import { extractShipmentLinkingKeys } from '../extraction'

describe('classifyCustomsDocumentFileName', () => {
  it('classifies supported customs document names deterministically', () => {
    expect(classifyCustomsDocumentFileName('Bill_of_Lading_Set_4.pdf')).toBe('bill_of_lading')
    expect(classifyCustomsDocumentFileName('Commercial Invoice 2026-04.pdf')).toBe('commercial_invoice')
    expect(classifyCustomsDocumentFileName('faktura-handlowa.pdf')).toBe('commercial_invoice')
    expect(classifyCustomsDocumentFileName('Packing_List_Set_4.pdf')).toBe('packing_list')
  })

  it('returns null for unsupported names', () => {
    expect(classifyCustomsDocumentFileName('warehouse-photo.pdf')).toBeNull()
  })

  it('extracts stable batch keys from set suffixes', () => {
    expect(resolveCustomsDocumentBatchKey('Bill_of_Lading_Set_4.pdf')).toBe('set_04')
    expect(resolveCustomsDocumentBatchKey('Commercial_Invoice_12.pdf')).toBe('set_12')
    expect(resolveCustomsDocumentBatchKey('Packing_List.pdf')).toBe('set_ungrouped')
  })

  it('partially classifies opaque names — MBL_COPY is missed, invoice word is caught', () => {
    const groups = groupCustomsDocumentFiles([
      { name: 'MBL_COPY_anon.pdf' },
      { name: 'invoice_packing_list_anon.pdf' },
    ])
    // MBL_COPY_anon has no matching filename pattern → skipped
    // invoice_packing_list_anon matches /\binvoice\b/ → commercial_invoice in set_ungrouped
    expect(groups).toHaveLength(1)
    expect(groups[0]?.isComplete).toBe(false) // incomplete: no B/L or packing list
    expect(groups[0]?.documents.commercial_invoice?.name).toBe('invoice_packing_list_anon.pdf')
  })

  it('groups documents by batch key before linking document kinds', () => {
    const groups = groupCustomsDocumentFiles([
      { name: 'Bill_of_Lading_Set_2.pdf' },
      { name: 'Commercial_Invoice_Set_1.pdf' },
      { name: 'Packing_List_Set_2.pdf' },
      { name: 'Bill_of_Lading_Set_1.pdf' },
      { name: 'Packing_List_Set_1.pdf' },
      { name: 'Commercial_Invoice_Set_2.pdf' },
    ])

    expect(groups).toHaveLength(2)
    expect(groups[0]?.batchKey).toBe('set_01')
    expect(groups[0]?.isComplete).toBe(true)
    expect(groups[0]?.documents.bill_of_lading?.name).toBe('Bill_of_Lading_Set_1.pdf')
    expect(groups[0]?.documents.commercial_invoice?.name).toBe('Commercial_Invoice_Set_1.pdf')
    expect(groups[0]?.documents.packing_list?.name).toBe('Packing_List_Set_1.pdf')
    expect(groups[1]?.batchKey).toBe('set_02')
    expect(groups[1]?.isComplete).toBe(true)
  })
})

describe('extractShipmentLinkingKeys', () => {
  it('extracts ISO 6346 container number', () => {
    const keys = extractShipmentLinkingKeys('Container No: TCKU1234567\nShipper: ABC')
    expect(keys).toContain('cntr:TCKU1234567')
  })

  it('normalises container number with internal spaces', () => {
    const keys = extractShipmentLinkingKeys('HLCU 123 4567')
    expect(keys).toContain('cntr:HLCU1234567')
  })

  it('extracts carrier-format B/L number (4 letters + 9 digits)', () => {
    const keys = extractShipmentLinkingKeys('B/L No: MAEU123456789')
    expect(keys).toContain('bl:MAEU123456789')
  })

  it('extracts B/L from implicit carrier format in body text', () => {
    const keys = extractShipmentLinkingKeys('Reference: HLCU987654321 for shipment')
    expect(keys).toContain('bl:HLCU987654321')
  })

  it('extracts invoice number via label', () => {
    const keys = extractShipmentLinkingKeys('Invoice No: FV2026001\nDate: 2026-01-01')
    expect(keys).toContain('inv:FV2026001')
  })

  it('extracts invoice number with Polish label', () => {
    const keys = extractShipmentLinkingKeys('Nr faktury: FV/2026/042')
    expect(keys).toContain('inv:FV2026042')
  })

  it('returns empty array for unrelated text', () => {
    const keys = extractShipmentLinkingKeys('Gross Weight: 5000 kg\nNet Weight: 4800 kg')
    expect(keys).toHaveLength(0)
  })
})

describe('groupCustomsDocumentFiles — content-based grouping', () => {
  const blText = 'B/L No: MAEU123456789\nContainer: TCKU1234567\nShipper: ABC Ltd'
  const invoiceText = 'Invoice No: INV001\nContainer: TCKU1234567\nSeller: ABC Ltd'
  const packingText = 'Packing List No: PL001\nContainer: TCKU1234567'

  it('groups three documents sharing a container number into one set', () => {
    const files = [
      { name: 'MBL_COPY_anon.pdf' },
      { name: 'invoice_anon.pdf' },
      { name: 'packlist_anon.pdf' },
    ]
    const hints = new Map<string, CustomsBatchDocumentHint>([
      ['MBL_COPY_anon.pdf', { kind: 'bill_of_lading', linkingKeys: extractShipmentLinkingKeys(blText) }],
      ['invoice_anon.pdf', { kind: 'commercial_invoice', linkingKeys: extractShipmentLinkingKeys(invoiceText) }],
      ['packlist_anon.pdf', { kind: 'packing_list', linkingKeys: extractShipmentLinkingKeys(packingText) }],
    ])

    const groups = groupCustomsDocumentFiles(files, hints)
    expect(groups).toHaveLength(1)
    expect(groups[0]?.isComplete).toBe(true)
    expect(groups[0]?.documents.bill_of_lading?.name).toBe('MBL_COPY_anon.pdf')
    expect(groups[0]?.documents.commercial_invoice?.name).toBe('invoice_anon.pdf')
    expect(groups[0]?.documents.packing_list?.name).toBe('packlist_anon.pdf')
  })

  it('separates two shipments sharing no identifiers into two groups', () => {
    const files = [
      { name: 'bl_1.pdf' },
      { name: 'inv_1.pdf' },
      { name: 'bl_2.pdf' },
      { name: 'inv_2.pdf' },
    ]
    const hints = new Map<string, CustomsBatchDocumentHint>([
      ['bl_1.pdf', { kind: 'bill_of_lading', linkingKeys: ['cntr:TCKU1111111'] }],
      ['inv_1.pdf', { kind: 'commercial_invoice', linkingKeys: ['cntr:TCKU1111111'] }],
      ['bl_2.pdf', { kind: 'bill_of_lading', linkingKeys: ['cntr:TCKU2222222'] }],
      ['inv_2.pdf', { kind: 'commercial_invoice', linkingKeys: ['cntr:TCKU2222222'] }],
    ])

    const groups = groupCustomsDocumentFiles(files, hints)
    expect(groups).toHaveLength(2)
  })

  it('falls back to single group when no linking keys are found', () => {
    const files = [
      { name: 'doc_a.pdf' },
      { name: 'doc_b.pdf' },
    ]
    const hints = new Map<string, CustomsBatchDocumentHint>([
      ['doc_a.pdf', { kind: 'bill_of_lading', linkingKeys: [] }],
      ['doc_b.pdf', { kind: 'commercial_invoice', linkingKeys: [] }],
    ])

    const groups = groupCustomsDocumentFiles(files, hints)
    expect(groups).toHaveLength(1)
    expect(groups[0]?.documents.bill_of_lading?.name).toBe('doc_a.pdf')
    expect(groups[0]?.documents.commercial_invoice?.name).toBe('doc_b.pdf')
  })

  it('falls back to filename grouping when no content hints provided', () => {
    const groups = groupCustomsDocumentFiles([
      { name: 'Bill_of_Lading_Set_1.pdf' },
      { name: 'Commercial_Invoice_Set_1.pdf' },
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]?.batchKey).toBe('set_01')
  })
})
