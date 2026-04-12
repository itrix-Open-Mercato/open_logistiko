import { readFileSync } from 'node:fs'

const MISTRAL_OCR_MODEL = 'mistral-ocr-latest'

export type MistralOcrResult = {
  text: string
  pageCount: number
  model: string
}

export function isMistralOcrAvailable(): boolean {
  return Boolean(process.env.MISTRAL_API_KEY?.trim())
}

async function createMistralClient() {
  // Dynamic import keeps the ESM-only @mistralai/mistralai out of the server bundle
  const { Mistral } = await import('@mistralai/mistralai')
  return new Mistral({
    apiKey: process.env.MISTRAL_API_KEY ?? '',
    retryConfig: {
      strategy: 'backoff',
      backoff: {
        initialInterval: 1000,
        maxInterval: 30_000,
        exponent: 1.5,
        maxElapsedTime: 120_000,
      },
      retryConnectionErrors: true,
    },
  })
}

export async function extractWithMistralOcr(filePath: string): Promise<MistralOcrResult | null> {
  if (!isMistralOcrAvailable()) return null

  let fileBuffer: Buffer
  try {
    fileBuffer = readFileSync(filePath)
  } catch (error) {
    console.error('[document_parser] failed to read file for OCR', filePath, error)
    return null
  }

  const base64 = fileBuffer.toString('base64')
  const client = await createMistralClient()

  try {
    const result = await client.ocr.process({
      model: MISTRAL_OCR_MODEL,
      document: {
        type: 'document_url',
        documentUrl: `data:application/pdf;base64,${base64}`,
      },
    })

    const pages = result.pages ?? []
    const pageTexts = pages.map((page) => page.markdown ?? '').filter(Boolean)

    if (!pageTexts.length) return null

    return {
      text: pageTexts.join('\n\n---\n\n'),
      pageCount: pages.length,
      model: MISTRAL_OCR_MODEL,
    }
  } catch (error) {
    console.error('[document_parser] Mistral OCR extraction failed', error)
    return null
  }
}
