import { readFileSync } from 'node:fs'
import { extractWithMistralOcr, isMistralOcrAvailable } from '../mistral-ocr'

jest.mock('node:fs', () => ({
  readFileSync: jest.fn(),
}))

const mockOcrProcess = jest.fn()

jest.mock('@mistralai/mistralai', () => ({
  Mistral: jest.fn().mockImplementation(() => ({
    ocr: { process: mockOcrProcess },
  })),
}))

const mockReadFileSync = readFileSync as jest.MockedFunction<typeof readFileSync>

const FAKE_PDF = Buffer.from('%PDF-1.4 fake content')

describe('isMistralOcrAvailable', () => {
  it('returns true when MISTRAL_API_KEY is set', () => {
    process.env.MISTRAL_API_KEY = 'test-key'
    expect(isMistralOcrAvailable()).toBe(true)
    delete process.env.MISTRAL_API_KEY
  })

  it('returns false when MISTRAL_API_KEY is absent', () => {
    delete process.env.MISTRAL_API_KEY
    expect(isMistralOcrAvailable()).toBe(false)
  })

  it('returns false for whitespace-only key', () => {
    process.env.MISTRAL_API_KEY = '   '
    expect(isMistralOcrAvailable()).toBe(false)
    delete process.env.MISTRAL_API_KEY
  })
})

describe('extractWithMistralOcr', () => {
  beforeEach(() => {
    process.env.MISTRAL_API_KEY = 'test-api-key'
    mockReadFileSync.mockReturnValue(FAKE_PDF)
    mockOcrProcess.mockReset()
  })

  afterEach(() => {
    delete process.env.MISTRAL_API_KEY
    jest.clearAllMocks()
  })

  it('returns null when MISTRAL_API_KEY is missing', async () => {
    delete process.env.MISTRAL_API_KEY
    const result = await extractWithMistralOcr('/some/file.pdf')
    expect(result).toBeNull()
  })

  it('calls Mistral SDK ocr.process with correct parameters', async () => {
    mockOcrProcess.mockResolvedValue({
      pages: [{ index: 0, markdown: 'Bill of Lading text' }],
    })

    const result = await extractWithMistralOcr('/test.pdf')

    expect(mockOcrProcess).toHaveBeenCalledWith({
      model: 'mistral-ocr-latest',
      document: {
        type: 'document_url',
        documentUrl: expect.stringMatching(/^data:application\/pdf;base64,/),
      },
    })

    expect(result?.text).toBe('Bill of Lading text')
    expect(result?.pageCount).toBe(1)
    expect(result?.model).toBe('mistral-ocr-latest')
  })

  it('joins multiple pages with separator', async () => {
    mockOcrProcess.mockResolvedValue({
      pages: [
        { index: 0, markdown: 'Page 1 text' },
        { index: 1, markdown: 'Page 2 text' },
      ],
    })

    const result = await extractWithMistralOcr('/multi-page.pdf')
    expect(result?.text).toContain('Page 1 text')
    expect(result?.text).toContain('Page 2 text')
    expect(result?.pageCount).toBe(2)
  })

  it('returns null when SDK throws an error', async () => {
    mockOcrProcess.mockRejectedValue(new Error('API error'))

    const result = await extractWithMistralOcr('/test.pdf')
    expect(result).toBeNull()
  })

  it('returns null when SDK throws a rate limit error', async () => {
    const rateLimitError = new Error('Rate limit exceeded')
    rateLimitError.name = 'RateLimitError'
    mockOcrProcess.mockRejectedValue(rateLimitError)

    const result = await extractWithMistralOcr('/test.pdf')
    expect(result).toBeNull()
  })

  it('returns null when file cannot be read', async () => {
    mockReadFileSync.mockImplementation(() => { throw new Error('ENOENT') })
    const result = await extractWithMistralOcr('/nonexistent.pdf')
    expect(result).toBeNull()
  })

  it('returns null when pages array is empty', async () => {
    mockOcrProcess.mockResolvedValue({ pages: [] })

    const result = await extractWithMistralOcr('/test.pdf')
    expect(result).toBeNull()
  })
})
