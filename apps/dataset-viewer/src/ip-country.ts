const COUNTRY_API = 'https://api.country.is/'

export async function fetchJson(url: string, fetcher: typeof fetch): Promise<unknown> {
  const response = await fetcher(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout?.(4000),
    referrerPolicy: 'no-referrer',
  })
  if (!response.ok) throw new Error(`請求失敗：${response.status}`)
  return response.json()
}

async function lookupCountry(fetcher: typeof fetch): Promise<string | undefined> {
  const location = await fetchJson(COUNTRY_API, fetcher).catch(() => null) as { country?: unknown } | null
  const country = typeof location?.country === 'string' ? location.country.trim().toUpperCase() : ''
  return /^[A-Z]{2}$/.test(country) ? country : undefined
}

let countryLookup: Promise<string | undefined> | undefined

// 默认语言与下载入口共用同一次地区查询。
export function getIpCountry(fetcher: typeof fetch = globalThis.fetch): Promise<string | undefined> {
  if (fetcher !== globalThis.fetch) return lookupCountry(fetcher)
  return countryLookup ??= lookupCountry(fetcher).then(country => {
    if (!country) countryLookup = undefined
    return country
  })
}
