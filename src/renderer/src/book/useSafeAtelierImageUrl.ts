import { useEffect, useState } from 'react'

/**
 * Chromium's Mojo GURL serializer drops `data:` URLs larger than `url::kMaxURLChars` (2 MiB),
 * causing 2K/4K Atelier PNGs (~4–10 MiB) to fail `<img src="data:...">` decoding with `naturalWidth === 0`.
 * Compact `data:` URLs stay inline; oversized base64 images are promoted to revocable `blob:` Object URLs.
 */
export const INLINE_DATA_URL_MAX_CHARS = 1_500_000

export function base64DataUrlToBlob(dataUrl: string): Blob | null {
  const commaIdx = dataUrl.indexOf(',')
  if (commaIdx < 0) return null
  const header = dataUrl.slice(0, commaIdx)
  const mimeMatch = /^data:([^;,]+);base64$/i.exec(header)
  if (!mimeMatch) return null
  try {
    const raw = atob(dataUrl.slice(commaIdx + 1))
    const len = raw.length
    const bytes = new Uint8Array(len)
    for (let i = 0; i < len; i++) {
      bytes[i] = raw.charCodeAt(i)
    }
    return new Blob([bytes], { type: mimeMatch[1] })
  } catch {
    return null
  }
}

export function useSafeAtelierImageUrl(sourceUrl: string | null | undefined): string | null {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() => {
    if (!sourceUrl) return null
    if (!sourceUrl.startsWith('data:') || sourceUrl.length <= INLINE_DATA_URL_MAX_CHARS) {
      return sourceUrl
    }
    return null
  })

  useEffect(() => {
    if (!sourceUrl) {
      setResolvedUrl(null)
      return
    }
    if (!sourceUrl.startsWith('data:') || sourceUrl.length <= INLINE_DATA_URL_MAX_CHARS) {
      setResolvedUrl(sourceUrl)
      return
    }
    const blob = base64DataUrlToBlob(sourceUrl)
    if (!blob) {
      setResolvedUrl(sourceUrl)
      return
    }
    const objectUrl = URL.createObjectURL(blob)
    setResolvedUrl(objectUrl)
    return () => {
      URL.revokeObjectURL(objectUrl)
    }
  }, [sourceUrl])

  return resolvedUrl
}
