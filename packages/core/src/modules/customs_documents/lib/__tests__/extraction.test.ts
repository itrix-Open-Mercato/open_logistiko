import { buildConsistencyChecks, extractCustomsFields, type CustomsDocumentFacts } from '../extraction'

describe('customs document extraction', () => {
  it('extracts core fields and produces deterministic consistency checks', () => {
    const billOfLading = extractCustomsFields('bill_of_lading', [
      'Bill of Lading No: BL-7788',
      'Shipper: Qingdao Rubber Ltd',
      'Consignee: Mercato Imports LLC',
      'Container No: MSKU1234567',
      'Description of Goods: industrial mining tyres',
      'Gross Weight: 12000 kg',
    ].join('\n'))
    const invoice = extractCustomsFields('commercial_invoice', [
      'Invoice No: INV-7788',
      'Seller: Qingdao Rubber Limited',
      'Buyer: Mercato Imports LLC',
      'Product Description: industrial mining tyres',
      'Quantity: 48 pcs',
      'HS Code: 4011800000',
      'Total: USD 32000',
    ].join('\n'))
    const packingList = extractCustomsFields('packing_list', [
      'Packing List No: PL-7788',
      'Description of Goods: industrial mining tyres',
      'Total Packages: 48 packages',
      'Gross Weight: 12000 kg',
      'Net Weight: 11500 kg',
    ].join('\n'))

    expect(billOfLading.documentNumber).toBe('BL-7788')
    expect(billOfLading.containerNumber).toBe('MSKU1234567')
    expect(invoice.invoiceHsCode).toBe('4011800000')
    expect(invoice.totalAmount).toBe(32000)
    expect(packingList.netWeightKg).toBe(11500)

    const facts: CustomsDocumentFacts[] = [
      { documentId: 'doc-bl', kind: 'bill_of_lading', ...billOfLading },
      { documentId: 'doc-inv', kind: 'commercial_invoice', ...invoice },
      { documentId: 'doc-pl', kind: 'packing_list', ...packingList },
    ]
    const checks = buildConsistencyChecks(facts)

    expect(checks.find((check) => check.field === 'gross_weight_kg')?.status).toBe('pass')
    expect(checks.find((check) => check.field === 'quantity')?.status).toBe('pass')
    expect(checks.find((check) => check.field === 'shipper_or_seller')?.status).toBe('pass')
    expect(checks.find((check) => check.field === 'consignee_or_buyer')?.status).toBe('pass')
  })

  it('marks numeric mismatches as failures', () => {
    const checks = buildConsistencyChecks([
      {
        documentId: 'doc-bl',
        kind: 'bill_of_lading',
        documentNumber: null,
        partyA: null,
        partyB: null,
        containerNumber: null,
        productDescription: null,
        productDescriptions: [],
        quantity: null,
        grossWeightKg: 12000,
        netWeightKg: null,
        totalAmount: null,
        currency: null,
        invoiceHsCode: null,
      },
      {
        documentId: 'doc-pl',
        kind: 'packing_list',
        documentNumber: null,
        partyA: null,
        partyB: null,
        containerNumber: null,
        productDescription: null,
        productDescriptions: [],
        quantity: null,
        grossWeightKg: 10000,
        netWeightKg: null,
        totalAmount: null,
        currency: null,
        invoiceHsCode: null,
      },
    ])

    expect(checks.find((check) => check.field === 'gross_weight_kg')?.status).toBe('fail')
  })

  it('extracts table-shaped PDF text from demo transport documents', () => {
    const billOfLading = extractCustomsFields('bill_of_lading', [
      'BILL OF LADING FOR OCEAN TRANSPORT OR MULTIMODAL',
      'B/L No.: 263535317 | SCAC: MAEU',
      'Shipper: Seller Set 2 [Jinan, Shandong, China]',
      'Consignee: Buyer Set 2 18 Jana Dantyszka Street, 02-054 Warsaw, Poland',
      'Container No. / Seal No.',
      'Qty',
      'Description of Goods',
      'Weight (KGS)',
      'MAEU3473196',
      '2 UNITS',
      '1 Container Said to Contain 2 UNITS',
      '17,800.000',
      'SITRAK C7H 4X2 TRACTOR TRUCK',
    ].join('\n'))
    const invoice = extractCustomsFields('commercial_invoice', [
      'COMMERCIAL INVOICE',
      'Seller (Set 2): Seller Set 2 [Jinan, Shandong, China]',
      'INVOICE NO.: YE253201XS-6 DATE: January 21, 2026',
      'Buyer: Buyer Set 2 [Warsaw, Poland]',
      'TOTAL',
      '2 UNITS',
      'SELLER: Seller Set 2',
      'BUYER: Buyer Set 2',
      'USD 95,600.00',
    ].join('\n'))
    const packingList = extractCustomsFields('packing_list', [
      'PACKING LIST',
      'Seller (Set 3): Seller Set 3 [Qingdao, Shandong, China]',
      'DATE: 2026-02-03 INVOICE NO.: UKOWRU23002-Z-18',
      'To Messrs: Buyer Set 3 Ukraine',
      'Qty',
      '(Units)',
      'N.W.',
      '(KGS)',
      'G.W.',
      '(KGS)',
      'TOTAL',
      '1',
      '33,500.00',
      '33,500',
    ].join('\n'))

    expect(billOfLading.documentNumber).toBe('263535317 | SCAC: MAEU')
    expect(billOfLading.quantity).toBe(2)
    expect(billOfLading.grossWeightKg).toBe(17800)
    expect(invoice.documentNumber).toBe('YE253201XS-6 DATE: January 21, 2026')
    expect(invoice.partyA).toBe('Seller Set 2 [Jinan, Shandong, China]')
    expect(invoice.quantity).toBe(2)
    expect(packingList.partyA).toBe('Seller Set 3 [Qingdao, Shandong, China]')
    expect(packingList.quantity).toBe(1)
    expect(packingList.grossWeightKg).toBe(33500)

    const checks = buildConsistencyChecks([
      { documentId: 'doc-bl', kind: 'bill_of_lading', ...billOfLading },
      { documentId: 'doc-inv', kind: 'commercial_invoice', ...invoice },
      { documentId: 'doc-pl', kind: 'packing_list', ...packingList },
    ])

    expect(checks.find((check) => check.field === 'gross_weight_kg')?.status).toBe('fail')
    expect(checks.find((check) => check.field === 'quantity')?.status).toBe('fail')
    expect(checks.find((check) => check.field === 'shipper_or_seller')?.status).toBe('pass')
    expect(checks.find((check) => check.field === 'consignee_or_buyer')?.status).toBe('pass')
  })

  it('extracts product descriptions from Open Logistiko table-shaped invoice lines', () => {
    const set1Invoice = extractCustomsFields('commercial_invoice', [
      'GOODS DESCRIPTION',
      'Container VIN Engine No. Description Unit Price (USD) Qty Amount (USD)',
      'SEGU7614252 LFNAHUMG6TAB98329 54244730 FAW 4x2 Chassis 30,700.00 1 30,700.00',
      'Model: CA5181P28K2L4E5A80',
    ].join('\n'))
    const set2Invoice = extractCustomsFields('commercial_invoice', [
      'Item Description and Specification Qty Unit Price (USD) Total FOB Amount (USD)',
      '1 SITRAK C7H 4x2 TRACTOR 1 UNIT 46,900.00 46,900.00',
      '2 SITRAK C7H 6x4 GRAIN CHASSIS 1 UNIT 48,700.00 48,700.00',
    ].join('\n'))
    const set3Invoice = extractCustomsFields('commercial_invoice', [
      'Marks & Nos. Commodity & Description Qty Unit Price Amount',
      'N/M Excavator FR335F (Cummins + Kawasaki) 1 715,000.00 715,000.00',
    ].join('\n'))
    const set4Invoice = extractCustomsFields('commercial_invoice', [
      'Description VIN Engine No. Container No. Model Price (GBP)',
      'JCB 455 I WHEELED LOADER PUN455ZXKT3597405U3273924 SEGU7625046 455 I 91,511.00',
      'EORI Commodity: 8429519900',
    ].join('\n'))
    const set5Invoice = extractCustomsFields('commercial_invoice', [
      'Marks & Numbers Items Quantity Unit Price (USD) Amount (USD)',
      'N/M TYRES 33 00/R51 24 PCS @ USD 16,958.0000 USD 406,992.00',
      'HS CODE: 4011.80',
    ].join('\n'))

    expect(set1Invoice.productDescription).toBe('FAW 4x2 Chassis')
    expect(set2Invoice.productDescription).toBe('SITRAK C7H 4x2 TRACTOR; SITRAK C7H 6x4 GRAIN CHASSIS')
    expect(set3Invoice.productDescription).toBe('Excavator FR335F (Cummins + Kawasaki)')
    expect(set4Invoice.productDescription).toBe('JCB 455 I WHEELED LOADER')
    expect(set5Invoice.productDescription).toBe('TYRES 33 00/R51')
    expect(set2Invoice.productDescriptions).toEqual([
      'SITRAK C7H 4x2 TRACTOR',
      'SITRAK C7H 6x4 GRAIN CHASSIS',
    ])
    expect(set5Invoice.invoiceHsCode).toBe('401180')
  })
})
