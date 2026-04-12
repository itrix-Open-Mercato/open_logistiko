import { fetchIsztar4Measures, summarizeIsztar4Measures } from '../isztar4'

describe('ISZTAR4 measure summarization', () => {
  it('summarizes the live ISZTAR4 measures payload shape used by tariffMeasures and taxes', () => {
    const summary = summarizeIsztar4Measures({
      nomenclature: {
        code: '4011800000',
        description: 'New pneumatic tyres, of rubber',
        supplementaryUnit: 'p/st',
      },
      tariffMeasures: [
        { description: 'Third country duty', dutyAmount: '4%' },
        { description: 'Airworthiness tariff suspension', dutyAmount: '0%' },
      ],
      taxes: [
        { description: 'Value added tax', dutyAmount: '23%' },
      ],
    })

    expect(summary.measureCount).toBe(2)
    expect(summary.taxCount).toBe(1)
    expect(summary.dutyExpressions).toEqual(expect.arrayContaining([
      'Third country duty',
      '4%',
      'Value added tax',
      '23%',
    ]))
    expect(summary.supplementaryUnits).toContain('p/st')
  })

  it('uses a broad Accept header because ISZTAR4 rejects application/json with 406', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ tariffMeasures: [], taxes: [] }),
    } as Response)

    await fetchIsztar4Measures({
      hsCode: '4011800000',
      date: '2026-04-11',
      language: 'PL',
    })

    expect(fetchMock).toHaveBeenCalledWith(expect.any(URL), {
      headers: { accept: '*/*' },
      signal: expect.any(AbortSignal),
    })
    fetchMock.mockRestore()
  })

  it('surfaces ISZTAR4 validation errors in failed measure responses', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({
        errors: [{
          'error-result': 'Nie znaleziono rekordu w bazie',
          'error-reason': 'Podany kod nomenklatury nie istnieje dla wybranej daty symulacji',
        }],
      }),
    } as Response)

    await expect(fetchIsztar4Measures({
      hsCode: '8701209000',
      date: '2026-04-11',
      language: 'PL',
    })).rejects.toThrow('Podany kod nomenklatury nie istnieje dla wybranej daty symulacji')

    fetchMock.mockRestore()
  })

  it('fails fast when ISZTAR4 does not respond before the timeout', async () => {
    jest.useFakeTimers()
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal
      if (signal instanceof AbortSignal) {
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      }
    }))

    const request = fetchIsztar4Measures({
      hsCode: '4011800000',
      date: '2026-04-11',
      language: 'PL',
      timeoutMs: 10,
    })

    const assertion = expect(request).rejects.toThrow('ISZTAR4 measures request timed out')
    await jest.advanceTimersByTimeAsync(10)
    await assertion

    fetchMock.mockRestore()
    jest.useRealTimers()
  })
})
