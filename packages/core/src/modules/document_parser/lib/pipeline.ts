import { extractAttachmentContent } from '@open-mercato/core/modules/attachments/lib/textExtraction'
import { detectDocumentType, type DetectedDocumentType } from './detector'
import { extractWithMistralOcr, isMistralOcrAvailable } from './mistral-ocr'

export type ParseDocumentInput = {
  filePath: string
  mimeType?: string | null
  fileName?: string | null
}

export type OcrSource = 'mistral_ocr' | 'markitdown' | 'pdftotext' | null

export type ParseDocumentResult = {
  rawText: string | null
  documentType: DetectedDocumentType | null
  documentTypeConfidence: number
  ocrSource: OcrSource
  /** 0–100. Below 60 means the extracted text is likely corrupted (e.g. unreadable fonts). */
  ocrConfidence: number
}

export type DocumentParserService = {
  parseDocument(input: ParseDocumentInput): Promise<ParseDocumentResult>
}

const NULL_RESULT: ParseDocumentResult = {
  rawText: null,
  documentType: null,
  documentTypeConfidence: 0,
  ocrSource: null,
  ocrConfidence: 0,
}

/**
 * Estimates OCR quality on a 0–100 scale.
 *
 * Penalises blocks of 3+ consecutive question marks (broken font encoding)
 * and rewards properly extracted Chinese characters (证明 OCR handled them).
 * A score below 60 should trigger human review.
 */
export function assessOcrConfidence(text: string): number {
  if (!text || text.trim().length === 0) return 0

  const total = text.length

  // Count characters in broken blocks (???, ????, …)
  const brokenMatches = text.match(/\?{3,}/g) ?? []
  const brokenChars = brokenMatches.reduce((sum, m) => sum + m.length, 0)

  // Reward readable CJK characters (they indicate font was properly embedded)
  const chineseChars = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? []).length

  const brokenRatio = brokenChars / total
  const chineseBonus = Math.min(chineseChars / total, 0.05) // max +5 pts bonus

  // Base score: 100 minus penalty proportional to broken chars
  // Broken ratio of 0.10 → score ~80, 0.30 → score ~55, 0.50 → score ~30
  const score = Math.round((1 - brokenRatio * 1.4 + chineseBonus) * 100)

  return Math.max(0, Math.min(100, score))
}

async function extractTextWithFallback(
  filePath: string,
  mimeType?: string | null,
): Promise<{ text: string | null; source: OcrSource }> {
  if (isMistralOcrAvailable()) {
    console.log('[document_parser] running Mistral OCR on', filePath)
    const ocrResult = await extractWithMistralOcr(filePath)
    if (ocrResult?.text?.trim()) {
      console.log('[document_parser] Mistral OCR success — pages:', ocrResult.pageCount, 'chars:', ocrResult.text.length)
      return { text: ocrResult.text, source: 'mistral_ocr' }
    }
    console.warn('[document_parser] Mistral OCR returned no text, falling back')
  }

  const fallbackText = await extractAttachmentContent({ filePath, mimeType })
  if (fallbackText?.trim()) {
    const source: OcrSource = fallbackText.includes('#') || fallbackText.includes('**')
      ? 'markitdown'
      : 'pdftotext'
    console.log('[document_parser] fallback extraction source:', source, 'chars:', fallbackText.length)
    return { text: fallbackText, source }
  }

  return { text: null, source: null }
}

export function createDocumentParserPipeline(): DocumentParserService {
  return {
    async parseDocument(input: ParseDocumentInput): Promise<ParseDocumentResult> {
      const { filePath, mimeType } = input

      if (!filePath) return NULL_RESULT

      const { text, source } = await extractTextWithFallback(filePath, mimeType)

      if (!text) return NULL_RESULT

      const ocrConfidence = assessOcrConfidence(text)
      const { documentType, confidence } = detectDocumentType(text)

      return {
        rawText: text,
        documentType,
        documentTypeConfidence: confidence,
        ocrSource: source,
        ocrConfidence,
      }
    },
  }
}
