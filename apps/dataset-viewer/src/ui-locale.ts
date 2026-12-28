import { useSyncExternalStore } from 'react'
import { getIpCountry } from './ip-country.ts'

// 界面用语的简繁两份写法：源码一律写繁体（地道用语），简体界面由本模块在渲染时转换。
// 词汇表记录了两岸四地用词不同的短语（先按长短替换），其余字符按字表逐字转换；
// 源字符串增改后由 test/ui-locale.test.ts 的逐句往返断言把关。
export type UiLocale = 'hant' | 'hans'
const STORAGE_KEY = 'kangxi-ui-locale'

// 繁→简词汇表。次序无关：应用前按长度降序排列，长的先替换。
const PHRASES: readonly (readonly [string, string])[] = [
  ['跳至頁碼', '跳转到页码'],
  ['網站導覽', '站点导航'],
  ['頂端工具列', '顶部工具栏'],
  ['純文字', '纯文本'],
  ['勘誤紀錄', '勘误记录'],
  ['對照圖', '对比图'],
  ['搜尋', '搜索'],
  ['紀錄', '记录'],
  ['記錄', '记录'],
  ['欄位', '字段'],
  ['點選', '点击'],
  ['遞增', '升序'],
  ['遞減', '降序'],
  ['跳至', '跳转'],
  ['選取', '选中'],
  ['文字', '文本'],
  ['勘誤紀錄清單', '勘误记录列表'],
  ['線上', '在线'],
  ['即時', '实时'],
  ['資訊', '信息'],
  ['連結', '链接'],
  ['載入', '加载'],
  ['數據', '数据'],
  ['標註', '标注'],
  ['日誌', '日志'],
  ['複製', '复制'],
  ['倉庫', '仓库'],
]

// 繁→簡字表，覆盖界面字符串里出现过的全部简繁异形字。
const CHAR_MAP = new Map<string, string>([
  ['於', '于'], ['頁', '页'], ['誤', '误'], ['駁', '驳'], ['縮', '缩'], ['錄', '录'],
  ['讀', '读'], ['選', '选'], ['為', '为'], ['後', '后'], ['裡', '里'], ['點', '点'],
  ['擊', '击'], ['註', '注'], ['誌', '志'], ['製', '制'], ['結', '结'], ['導', '导'],
  ['覽', '览'], ['圖', '图'], ['倉', '仓'], ['庫', '库'], ['這', '这'], ['內', '内'],
  ['開', '开'], ['關', '关'], ['閉', '闭'], ['顯', '显'], ['隱', '隐'], ['尋', '寻'],
  ['書', '书'], ['詳', '详'], ['錯', '错'], ['暫', '暂'], ['無', '无'], ['請', '请'],
  ['輸', '输'], ['過', '过'], ['還', '还'], ['進', '进'], ['遠', '远'], ['運', '运'],
  ['邊', '边'], ['連', '连'], ['難', '难'], ['長', '长'], ['門', '门'], ['問', '问'], ['載', '载'], ['戶', '户'], ['敗', '败'],
  ['間', '间'], ['聞', '闻'], ['閱', '阅'], ['頂', '顶'], ['項', '项'], ['順', '顺'],
  ['預', '预'], ['條', '条'], ['篩', '筛'], ['單', '单'], ['態', '态'], ['對', '对'], ['狀', '状'],
  ['區', '区'], ['帶', '带'], ['線', '线'], ['組', '组'], ['紙', '纸'], ['張', '张'],
  ['實', '实'], ['際', '际'], ['當', '当'], ['沒', '没'], ['統', '统'], ['個', '个'],
  ['來', '来'], ['見', '见'], ['變', '变'], ['發', '发'], ['據', '据'], ['數', '数'],
  ['標', '标'], ['記', '记'], ['紀', '纪'], ['複', '复'], ['復', '复'], ['貼', '贴'], ['側', '侧'],
  ['僅', '仅'], ['時', '时'], ['試', '试'], ['與', '与'], ['體', '体'], ['類', '类'],
  ['語', '语'], ['換', '换'], ['簡', '简'], ['獲', '获'], ['適', '适'], ['別', '别'], ['務', '务'], ['響', '响'], ['應', '应'],
  ['訂', '订'], ['擇', '择'], ['韻', '韵'], ['從', '从'], ['掃', '扫'],
  ['裝', '装'], ['範', '范'], ['圍', '围'], ['雙', '双'], ['歡', '欢'], ['廣', '广'],
  ['歸', '归'], ['斷', '断'], ['絕', '绝'], ['級', '级'], ['檢', '检'], ['構', '构'],
  ['機', '机'], ['碼', '码'], ['認', '认'], ['層', '层'], ['職', '职'],
])

const SORTED_PHRASES = [...PHRASES].sort((a, b) => b[0].length - a[0].length)

/** 繁体界面文字 → 简体界面文字。只用于界面用语，绝不用于数据集正文。 */
export function toHans(text: string): string {
  let out = text
  for (const [from, to] of SORTED_PHRASES) out = out.replaceAll(from, to)
  let converted = ''
  for (const ch of out) converted += CHAR_MAP.get(ch) ?? ch
  return converted
}

function parseUiLocale(value: string | null): UiLocale | undefined {
  return value === 'hans' || value === 'hant' ? value : undefined
}

function readStoredLocale(): UiLocale | undefined {
  try {
    return parseUiLocale(localStorage.getItem(STORAGE_KEY))
  } catch {
    return undefined
  }
}

let preferredLocale = readStoredLocale()
let defaultLocale: UiLocale = 'hant'
let locale = preferredLocale ?? defaultLocale
const initialTitle = typeof document === 'undefined' ? '' : document.title
const listeners = new Set<() => void>()

// 同源的首页预览 iframe 收不到本页的切换通知，靠 storage 事件跟上（其余标签页同理）。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key !== STORAGE_KEY) return
    preferredLocale = parseUiLocale(event.newValue)
    adoptLocale(preferredLocale ?? defaultLocale)
    if (!preferredLocale) void initializeUiLocale()
  })
}

function adoptLocale(next: UiLocale) {
  if (next === locale) return
  locale = next
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next === 'hans' ? 'zh-Hans' : 'zh-Hant'
    document.title = next === 'hans' ? toHans(initialTitle) : initialTitle
  }
  listeners.forEach(listener => listener())
}

// 首次渲染前恢复上次的选择；阅读页会按页码更新标题。
if (locale === 'hans' && typeof document !== 'undefined') {
  document.documentElement.lang = 'zh-Hans'
  document.title = toHans(initialTitle)
}

export function getUiLocale(): UiLocale {
  return locale
}

export function subscribeUiLocale(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setUiLocale(next: UiLocale): void {
  preferredLocale = next
  try { localStorage.setItem(STORAGE_KEY, next) } catch { /* 隐私模式等场景界面照常切换 */ }
  adoptLocale(next)
}

export async function initializeUiLocale(fetcher?: typeof fetch): Promise<void> {
  if (preferredLocale) return
  defaultLocale = await getIpCountry(fetcher) === 'CN' ? 'hans' : 'hant'
  // 查询期间可能已经手动切换，或从另一标签页收到用户的选择。
  if (!preferredLocale) adoptLocale(defaultLocale)
}

/** 渲染时把繁体源文字按当前界面语言输出；组件里经 useUiText 取得。 */
export function uiText(text: string): string {
  return locale === 'hans' ? toHans(text) : text
}

export function useUiLocale(): UiLocale {
  return useSyncExternalStore(subscribeUiLocale, getUiLocale, getUiLocale)
}

export function useUiText(): (text: string) => string {
  useUiLocale()
  return uiText
}
