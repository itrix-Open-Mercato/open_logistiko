import type { CustomsLineItem } from '../data/entities'

export type HsReference = {
  hsCode: string
  description: string
  aliases: string[]
  keywords: string[]
}

export type HsCandidateDraft = {
  hsCode: string
  description: string
  score: number
  explanation: string
  sourceBreakdown: Record<string, unknown>
}

export type GoodsDescriptionLanguage = 'zh' | 'en' | 'mixed' | 'unknown'

export type HsCandidateHistory = {
  description: string
  hsCode: string
  hsDescription: string | null
  confidenceScore: string | null
}

type LanguageContext = {
  detectedLanguage: GoodsDescriptionLanguage
  translatedGoodsDescription: string
}

const REFERENCES: HsReference[] = [
  {
    hsCode: '4011800000',
    description: 'New pneumatic tyres, of rubber, of a kind used on construction, mining or industrial handling vehicles and machines',
    aliases: ['industrial tyres', 'construction tyres', 'mining tyres', 'otr tires', 'earthmover tyres', '工程轮胎', '矿用轮胎'],
    keywords: ['tyre', 'tire', 'rubber', 'industrial', 'construction', 'mining', 'earthmover', 'wheel', '轮胎', '橡胶'],
  },
  {
    hsCode: '8429521000',
    description: 'Self-propelled mechanical shovels, excavators and shovel loaders with a 360 degree revolving superstructure',
    aliases: ['excavator', 'crawler excavator', 'hydraulic excavator', '挖掘机', '履带挖掘机'],
    keywords: ['excavator', 'shovel', 'crawler', 'hydraulic', 'digging', 'loader', 'self propelled', '挖掘', '液压'],
  },
  {
    hsCode: '8429519900',
    description: 'Self-propelled front-end shovel loaders, other than underground loaders',
    aliases: ['wheeled loader', 'wheel loader', 'front end loader', 'jcb loader'],
    keywords: ['wheeled', 'wheel', 'loader', 'jcb', 'shovel', 'self propelled'],
  },
  {
    hsCode: '8701211000',
    description: 'New road tractors for semi-trailers with only compression-ignition internal combustion engine',
    aliases: ['tractor truck', 'truck tractor', 'road tractor', 'semi trailer tractor', 'sitrak tractor', 'sitrak c7h 4x2 tractor', 'c7h 4x2 tractor', '牵引车', '半挂牵引车'],
    keywords: ['tractor', 'truck', 'semi', 'trailer', 'vehicle', 'road', 'sitrak', '牵引', '卡车'],
  },
  {
    hsCode: '8706009900',
    description: 'Chassis fitted with engines, for motor vehicles',
    aliases: ['vehicle chassis', 'truck chassis', 'chassis with engine', 'faw chassis', 'grain chassis', '车辆底盘', '发动机底盘'],
    keywords: ['chassis', 'engine', 'vehicle', 'truck', 'motor', 'faw', 'grain', '底盘', '发动机'],
  },
]

function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function detectGoodsDescriptionLanguage(value: string | null | undefined): GoodsDescriptionLanguage {
  const source = value ?? ''
  const hasChinese = /[\u3400-\u9fff]/u.test(source)
  const hasLatin = /[a-z]/iu.test(source)
  if (hasChinese && hasLatin) return 'mixed'
  if (hasChinese) return 'zh'
  if (hasLatin) return 'en'
  return 'unknown'
}

export function translateGoodsDescription(value: string | null | undefined): string {
  const replacements: Array<[RegExp, string]> = [
    [/工程轮胎/gu, 'construction tyres'],
    [/矿用轮胎/gu, 'mining tyres'],
    [/轮胎/gu, 'tyres'],
    [/橡胶/gu, 'rubber'],
    [/挖掘机/gu, 'excavator'],
    [/履带挖掘机/gu, 'crawler excavator'],
    [/挖掘/gu, 'excavator'],
    [/液压/gu, 'hydraulic'],
    [/牵引车/gu, 'tractor truck'],
    [/半挂牵引车/gu, 'semi trailer tractor'],
    [/牵引/gu, 'tractor'],
    [/卡车/gu, 'truck'],
    [/车辆底盘/gu, 'vehicle chassis'],
    [/发动机底盘/gu, 'chassis fitted with engine'],
    [/底盘/gu, 'chassis'],
    [/发动机/gu, 'engine'],
  ]
  return replacements.reduce((description, [pattern, replacement]) => description.replace(pattern, replacement), value ?? '')
}

export function normalizeHsCode(value: string): string {
  const digits = value.replace(/\D/g, '')
  return digits.length >= 10 ? digits.slice(0, 10) : digits.padEnd(10, '0')
}

function scoreReference(
  reference: HsReference,
  haystack: string,
  invoiceHsCode: string | null | undefined,
  languageContext: LanguageContext,
): HsCandidateDraft | null {
  const matchedKeywords = reference.keywords.filter((keyword) => haystack.includes(normalizeText(keyword)))
  const matchedAliases = reference.aliases.filter((alias) => haystack.includes(normalizeText(alias)))
  const normalizedReferenceCode = normalizeHsCode(reference.hsCode)
  const normalizedInvoiceCode = invoiceHsCode ? normalizeHsCode(invoiceHsCode) : null
  const invoiceBoost = normalizedInvoiceCode && normalizedReferenceCode.startsWith(normalizedInvoiceCode.slice(0, 6)) ? 45 : 0
  const score = Math.min(100, matchedKeywords.length * 8 + matchedAliases.length * 18 + invoiceBoost)
  if (score <= 0) return null
  const reasons = [
    matchedAliases.length ? `alias match: ${matchedAliases.join(', ')}` : null,
    matchedKeywords.length ? `keyword match: ${matchedKeywords.join(', ')}` : null,
    invoiceBoost ? `invoice HS prefix boost: ${normalizedInvoiceCode}` : null,
  ].filter((reason): reason is string => typeof reason === 'string')
  return {
    hsCode: normalizedReferenceCode,
    description: reference.description,
    score,
    explanation: reasons.join('; '),
    sourceBreakdown: {
      matchedAliases,
      matchedKeywords,
      invoiceHsCode: normalizedInvoiceCode,
      invoiceBoost,
      ...languageContext,
    },
  }
}

function tokenOverlap(left: string, right: string): number {
  const leftTokens = new Set(normalizeText(left).split(' ').filter((token) => token.length >= 3))
  const rightTokens = new Set(normalizeText(right).split(' ').filter((token) => token.length >= 3))
  if (!leftTokens.size || !rightTokens.size) return 0
  const intersection = [...leftTokens].filter((token) => rightTokens.has(token)).length
  return intersection / Math.max(leftTokens.size, rightTokens.size)
}

function scoreHistory(
  lineItem: CustomsLineItem,
  history: HsCandidateHistory[],
  languageContext: LanguageContext,
): HsCandidateDraft[] {
  return history
    .map((decision) => {
      const overlap = tokenOverlap(lineItem.description, decision.description)
      if (overlap < 0.5) return null
      const confidence = Number.parseFloat(decision.confidenceScore ?? '')
      const confidenceBoost = Number.isFinite(confidence) ? Math.min(12, Math.max(0, confidence / 10)) : 0
      return {
        hsCode: normalizeHsCode(decision.hsCode),
        description: decision.hsDescription ?? 'Previously selected HS code for similar goods',
        score: Math.min(100, Math.round(70 + overlap * 18 + confidenceBoost)),
        explanation: `history match: ${decision.description}`,
        sourceBreakdown: {
          historyMatch: true,
          historicalDescription: decision.description,
          historicalConfidenceScore: decision.confidenceScore,
          ...languageContext,
        },
      }
    })
    .filter((candidate) => candidate !== null) as HsCandidateDraft[]
}

export function buildHsCandidateDrafts(lineItem: CustomsLineItem, history: HsCandidateHistory[] = []): HsCandidateDraft[] {
  const translatedGoodsDescription = translateGoodsDescription(lineItem.description)
  const detectedLanguage = detectGoodsDescriptionLanguage(lineItem.description)
  const haystack = normalizeText([
    translatedGoodsDescription,
    lineItem.invoiceHsCode,
    lineItem.sourceJson ? JSON.stringify(lineItem.sourceJson) : '',
  ].join(' '))
  const languageContext = {
    detectedLanguage,
    translatedGoodsDescription,
  }

  // If the invoice document contains an HS code, use it as the primary candidate.
  // This is the most reliable signal: the exporter/seller already classified the goods.
  const invoiceCandidates: HsCandidateDraft[] = []
  if (lineItem.invoiceHsCode) {
    const normalized = normalizeHsCode(lineItem.invoiceHsCode)
    invoiceCandidates.push({
      hsCode: normalized,
      description: `${lineItem.description}`,
      score: 80,
      explanation: `HS code taken directly from commercial invoice (${lineItem.invoiceHsCode})`,
      sourceBreakdown: {
        invoiceSource: true,
        invoiceHsCode: normalized,
        ...languageContext,
      },
    })
  }

  const drafts = [
    ...invoiceCandidates,
    ...scoreHistory(lineItem, history, languageContext),
    ...REFERENCES
      .map((reference) => scoreReference(reference, haystack, lineItem.invoiceHsCode, languageContext))
      .filter((candidate): candidate is HsCandidateDraft => candidate !== null),
  ]
    .sort((left, right) => right.score - left.score || left.hsCode.localeCompare(right.hsCode))
    .filter((candidate, index, candidates) => candidates.findIndex((item) => item.hsCode === candidate.hsCode) === index)
    .slice(0, 5)

  return drafts
}
