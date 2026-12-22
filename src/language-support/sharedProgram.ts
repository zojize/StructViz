import LZString from 'lz-string'

const { compressToEncodedURIComponent, decompressFromEncodedURIComponent } = LZString

/** Decode current links and older links whose payload was URI-encoded twice. */
export function readSharedProgram(params: URLSearchParams, languages: readonly string[]): { code: string, language?: string } | null {
  const payload = params.get('code')
  const language = params.get('language') ?? undefined
  if (!payload || (language !== undefined && !languages.includes(language)))
    return null
  const candidates = [payload]
  try {
    candidates.push(decodeURIComponent(payload))
  }
  catch {
    // A malformed percent escape must not interrupt application startup.
  }
  for (const candidate of candidates) {
    const normalized = candidate.replaceAll(' ', '+')
    const code = decompressFromEncodedURIComponent(normalized)
    // The decoder is permissive about corrupt/truncated input. Only accept a
    // complete payload produced by the encoder, including an empty program.
    if (code !== null && compressToEncodedURIComponent(code) === normalized)
      return { code, language }
  }
  return null
}

export function sharedProgramUrl(currentUrl: string, code: string, language: string): string {
  const url = new URL(currentUrl)
  url.searchParams.set('code', compressToEncodedURIComponent(code))
  url.searchParams.set('language', language)
  return url.href
}
