import { buildHsCandidateDrafts, detectGoodsDescriptionLanguage, normalizeHsCode, translateGoodsDescription } from '../hsCandidates'

describe('customs HS candidate retrieval', () => {
  it('normalizes HS codes to the 10 digit ISZTAR4 nomenclature format', () => {
    expect(normalizeHsCode('4011.80')).toBe('4011800000')
    expect(normalizeHsCode('401180000099')).toBe('4011800000')
  })

  it('ranks Chinese industrial tyre descriptions deterministically', () => {
    const [candidate] = buildHsCandidateDrafts({
      id: 'line-1',
      caseId: 'case-1',
      organizationId: 'org-1',
      tenantId: 'tenant-1',
      description: '工程轮胎 / 矿用轮胎, industrial rubber tyres',
      invoiceHsCode: '401180',
      status: 'pending',
      quantity: null,
      grossWeightKg: null,
      netWeightKg: null,
      sourceJson: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    })

    expect(candidate.hsCode).toBe('4011800000')
    expect(candidate.score).toBeGreaterThanOrEqual(75)
    expect(candidate.explanation).toContain('invoice HS prefix boost')
    expect(candidate.sourceBreakdown).toMatchObject({
      invoiceHsCode: '4011800000',
    })
  })

  it('returns empty candidates when no reference matches and no invoice HS code is present', () => {
    const candidates = buildHsCandidateDrafts({
      id: 'line-1',
      caseId: 'case-1',
      organizationId: 'org-1',
      tenantId: 'tenant-1',
      description: 'unclassified sample goods',
      invoiceHsCode: null,
      status: 'pending',
      quantity: null,
      grossWeightKg: null,
      netWeightKg: null,
      sourceJson: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    })

    expect(candidates).toHaveLength(0)
  })

  it('returns invoice HS code as top candidate when present', () => {
    const [candidate] = buildHsCandidateDrafts({
      id: 'line-1',
      caseId: 'case-1',
      organizationId: 'org-1',
      tenantId: 'tenant-1',
      description: 'unclassified sample goods',
      invoiceHsCode: '8544.42',
      status: 'pending',
      quantity: null,
      grossWeightKg: null,
      netWeightKg: null,
      sourceJson: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    })

    expect(candidate.hsCode).toBe('8544420000')
    expect(candidate.score).toBe(80)
    expect(candidate.sourceBreakdown).toMatchObject({ invoiceSource: true })
  })

  it('ranks distinct Open Logistiko vehicle and machinery descriptions above the tyre fallback', () => {
    const cases = [
      { description: 'FAW 4x2 Chassis', expectedHsCode: '8706009900' },
      { description: 'SITRAK C7H 4x2 TRACTOR; SITRAK C7H 6x4 GRAIN CHASSIS', expectedHsCode: '8701211000' },
      { description: 'Excavator FR335F (Cummins + Kawasaki)', expectedHsCode: '8429521000' },
      { description: 'JCB 455 I WHEELED LOADER', expectedHsCode: '8429519900' },
      { description: 'TYRES 33 00/R51', invoiceHsCode: '4011.80', expectedHsCode: '4011800000' },
    ]

    for (const item of cases) {
      const [candidate] = buildHsCandidateDrafts({
        id: `line-${item.expectedHsCode}`,
        caseId: 'case-1',
        organizationId: 'org-1',
        tenantId: 'tenant-1',
        description: item.description,
        invoiceHsCode: item.invoiceHsCode ?? null,
        status: 'pending',
        quantity: null,
        grossWeightKg: null,
        netWeightKg: null,
        sourceJson: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      })

      expect(candidate.hsCode).toBe(item.expectedHsCode)
      expect(candidate.sourceBreakdown).not.toEqual({ fallback: true })
    }
  })

  it('detects and translates Chinese goods descriptions before ranking', () => {
    expect(detectGoodsDescriptionLanguage('工程轮胎 / mining tyres')).toBe('mixed')
    expect(translateGoodsDescription('工程轮胎 / 矿用轮胎')).toContain('construction tyres')
  })

  it('uses historical HS decisions for similar goods', () => {
    const [candidate] = buildHsCandidateDrafts({
      id: 'line-history',
      caseId: 'case-1',
      organizationId: 'org-1',
      tenantId: 'tenant-1',
      description: 'SITRAK C7H 4x2 TRACTOR',
      invoiceHsCode: null,
      status: 'pending',
      quantity: null,
      grossWeightKg: null,
      netWeightKg: null,
      sourceJson: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    }, [{
      description: 'SITRAK C7H 4x2 TRACTOR',
      hsCode: '8701211000',
      hsDescription: 'Previously selected tractor code',
      confidenceScore: '95',
    }])

    expect(candidate.hsCode).toBe('8701211000')
    expect(candidate.sourceBreakdown).toMatchObject({ historyMatch: true })
  })
})
