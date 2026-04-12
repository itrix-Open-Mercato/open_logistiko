export type DetectedDocumentType = 'bill_of_lading' | 'commercial_invoice' | 'packing_list'

export type DetectionResult = {
  documentType: DetectedDocumentType | null
  confidence: number
}

const SCORING_CONFIG: Array<{
  kind: DetectedDocumentType
  anchor: RegExp[]
  signal: RegExp[]
}> = [
  {
    kind: 'bill_of_lading',
    anchor: [
      /bill of lading/i,
      /\bb\/l\b/i,
      /\bbl\s*no\b/i,
      /master\s+bill/i,
      /\bmbl\b/i,
      /ocean\s+(?:bill|transport)/i,
      /提单/,
    ],
    signal: [
      /port of (?:loading|discharge)/i,
      /notify party/i,
      /\bcarrier\b/i,
      /\bvessel\b/i,
      /\bshipper\b/i,
      /multimodal/i,
      /\bscac\b/i,
    ],
  },
  {
    kind: 'commercial_invoice',
    anchor: [
      /commercial\s+invoice/i,
      /\bINVOICE\b/,                             // standalone heading "INVOICE" (without "commercial")
      /invoice\s+no[.:\s]/i,
      /inv\s*\.\s*no\b/i,                        // short form "INV.NO:" common in Asian trade docs
      /invoice\s+date/i,
      /faktura\s+handlowa/i,
      /\bfaktura\s+(?:vat|pro\s*forma|nr)\b/i,
      /\bnr\s+faktury\b/i,
      /\bfaktura\b/i,
      /发\s*票/,                                  // allow optional space in Chinese (e.g. "发 票")
    ],
    signal: [
      /unit\s+price/i,
      /total\s+amount/i,
      /payment\s+terms/i,
      /\bincoterms\b/i,
      /\bseller\b/i,
      /\bbuyer\b/i,
      /fob\s+amount/i,
      /\bsprzedawca\b/i,  // Polish "seller"
      /\bnabywca\b/i,     // Polish "buyer"
      /\bwarto[śs][ćc]\b/i, // Polish "value/amount"
      /商业发票/,
    ],
  },
  {
    kind: 'packing_list',
    anchor: [
      /packing\s+list/i,
      /packing\s+no/i,
      /lista\s+pakowania/i,
      /\bspecyfikacja\s+(?:pakowania|towarów)\b/i, // Polish packing specification
      /装箱单/,
    ],
    signal: [
      /net\s+weight/i,
      /gross\s+weight/i,
      /\bcarton/i,
      /\bpackage/i,
      /\bdimension/i,
      /\bwaga\s+brutto\b/i, // Polish gross weight
      /\bwaga\s+netto\b/i,  // Polish net weight
      /毛重/,
      /净重/,
    ],
  },
]

const ANCHOR_SCORE = 3
const SIGNAL_SCORE = 1
const MIN_SCORE_TO_CLASSIFY = 3
const TIE_MARGIN = 2

export function detectDocumentType(content: string): DetectionResult {
  const scores: Record<DetectedDocumentType, number> = {
    bill_of_lading: 0,
    commercial_invoice: 0,
    packing_list: 0,
  }

  for (const { kind, anchor, signal } of SCORING_CONFIG) {
    for (const pattern of anchor) {
      if (pattern.test(content)) scores[kind] += ANCHOR_SCORE
    }
    for (const pattern of signal) {
      if (pattern.test(content)) scores[kind] += SIGNAL_SCORE
    }
  }

  const sorted = (Object.entries(scores) as Array<[DetectedDocumentType, number]>).sort(
    (a, b) => b[1] - a[1],
  )
  const best = sorted[0]
  const second = sorted[1]

  if (!best || best[1] < MIN_SCORE_TO_CLASSIFY) {
    return { documentType: null, confidence: 0 }
  }

  // When packing_list and commercial_invoice are tied, prefer commercial_invoice
  // (combined invoice+packing list documents are more useful classified as invoices)
  if (
    second &&
    best[1] - second[1] < TIE_MARGIN &&
    best[0] === 'packing_list' &&
    scores.commercial_invoice >= MIN_SCORE_TO_CLASSIFY
  ) {
    const maxPossible = ANCHOR_SCORE * SCORING_CONFIG.find((c) => c.kind === 'commercial_invoice')!.anchor.length
      + SIGNAL_SCORE * SCORING_CONFIG.find((c) => c.kind === 'commercial_invoice')!.signal.length
    return {
      documentType: 'commercial_invoice',
      confidence: Math.round(Math.min(100, (scores.commercial_invoice / maxPossible) * 100)),
    }
  }

  const maxPossible = ANCHOR_SCORE * SCORING_CONFIG.find((c) => c.kind === best[0])!.anchor.length
    + SIGNAL_SCORE * SCORING_CONFIG.find((c) => c.kind === best[0])!.signal.length
  const confidence = Math.round(Math.min(100, (best[1] / maxPossible) * 100))

  return { documentType: best[0], confidence }
}
