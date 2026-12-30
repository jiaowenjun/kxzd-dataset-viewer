// 搜索结果的渐进列表策略：macOS 内嵌 WKWebView 首次排版生僻字摘要很慢，
// 首屏只显示 10 条，用户每次再加载 10 条；Web 与 Windows 维持原来的 100 条。
export interface SearchLimitPolicy {
  initialLimit: number
  step: number
  max: number
}

export const DEFAULT_SEARCH_LIMIT: SearchLimitPolicy = Object.freeze({
  initialLimit: 100,
  step: 100,
  max: 100,
})

export const MAC_DESKTOP_SEARCH_LIMIT: SearchLimitPolicy = Object.freeze({
  initialLimit: 10,
  step: 10,
  max: 100,
})

export function isMacDesktopHost(desktop: boolean, userAgent: string) {
  return desktop && /(Macintosh|Mac OS X)/.test(userAgent)
}

export function searchLimitPolicy(desktop: boolean, userAgent: string): SearchLimitPolicy {
  return isMacDesktopHost(desktop, userAgent) ? MAC_DESKTOP_SEARCH_LIMIT : DEFAULT_SEARCH_LIMIT
}

export function nextSearchLimit(current: number, policy: SearchLimitPolicy) {
  return Math.min(policy.max, current + policy.step)
}
