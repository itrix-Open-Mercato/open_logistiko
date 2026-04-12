jest.mock('@mistralai/mistralai', () => ({
  Mistral: jest.fn().mockImplementation(() => ({
    ocr: { process: jest.fn() },
  })),
}))

import { assessOcrConfidence } from '../pipeline'

describe('assessOcrConfidence', () => {
  it('returns 0 for null-like empty text', () => {
    expect(assessOcrConfidence('')).toBe(0)
    expect(assessOcrConfidence('   ')).toBe(0)
  })

  it('returns 100 for clean English text', () => {
    const clean = 'COMMERCIAL INVOICE\nBill of Lading\nDescription of Goods: Steel parts\nQuantity: 100 units'
    expect(assessOcrConfidence(clean)).toBe(100)
  })

  it('returns 100 for clean text with properly embedded Chinese', () => {
    const withChinese = '发票\nCOMMERCIAL INVOICE\n装箱单 PACKING LIST\nQuantity: 50 SET'
    const score = assessOcrConfidence(withChinese)
    expect(score).toBe(100)
  })

  it('penalises a single short broken block lightly', () => {
    // 11 broken chars out of ~200 total → ratio ~5% → score ~93
    const text = '???????????\nDONGFANG PRECISION MOULD CO., LTD.\n15 CHANGJIANG ROAD, JIAOJIANG, TAIZHOU, ZHEJIANG, CHINA.\nCOMMERCIAL INVOICE\nINVOICE NO: DF260201A\nHS CODE: 8480719090\nMOLD SPARE PART 1 SET EUR 3,347.00'
    const score = assessOcrConfidence(text)
    expect(score).toBeGreaterThanOrEqual(60)
    expect(score).toBeLessThan(100)
  })

  it('returns score below 60 for heavily broken text', () => {
    // ~40% broken chars
    const broken = '??????????????????????????????????????????'
      + ' SOME TEXT HERE some more text and more content abc def ghi'
    const score = assessOcrConfidence(broken)
    expect(score).toBeLessThan(60)
  })

  it('returns 0 for fully broken text', () => {
    const allBroken = '???????????????????????????????????????????????????????????????????'
    expect(assessOcrConfidence(allBroken)).toBe(0)
  })

  it('scores above threshold for real agency 1 invoice pattern', () => {
    // Mirrors actual OCR output: small broken header, rest is clean English
    const realWorldSample = [
      '??????????',
      'NINGBO HUAXIN TRADE CO., LTD.',
      'Room 501, Building 9, Haishu Tech Park',
      'INVOICE NO: HX26-22VT',
      'P.O.E.: NINGBO, CHINA',
      'P.O.D.: GDANSK, POLAND',
      '| Description | Quantity | Unit Price | Amount |',
      '| Steel Fasteners | 5000 PCS | USD 0.25 | USD 1,250.00 |',
      'TOTAL: USD 1,250.00',
    ].join('\n')

    const score = assessOcrConfidence(realWorldSample)
    expect(score).toBeGreaterThanOrEqual(60)
  })
})
