import { History, X } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import changelogMarkdown from '../../../CHANGELOG.md?raw'
import { useUiText } from './ui-locale'

export type ChangelogVersion = {
  version: string
  date: string
  /** 版本小节里条目之前的说明段（数据快照等）。 */
  lead: string
  items: readonly string[]
}

const VERSION_HEADING = /^## (v\d+(?:\.\d+)+)（(\d{4}-\d{2}-\d{2})）\s*$/

/** 只收正式版本小节：跳过面向仓库读者的开头说明和「未发布」小节。 */
export function parseChangelog(markdown: string): ChangelogVersion[] {
  const versions: ChangelogVersion[] = []
  let current: { version: string; date: string; lead: string; items: string[] } | undefined
  const finish = () => {
    if (current) versions.push(current)
    current = undefined
  }
  for (const line of markdown.split(/\r?\n/)) {
    const heading = VERSION_HEADING.exec(line)
    if (heading) {
      finish()
      current = { version: heading[1], date: heading[2], lead: '', items: [] }
    } else if (line.startsWith('## ')) {
      finish()
    } else if (current) {
      if (line.startsWith('- ')) current.items.push(line.slice(2).trim())
      else if (line.trim() && !current.lead) current.lead = line.trim()
    }
  }
  finish()
  return versions
}

/** 行内 `` `代码` `` 片段渲染成 code 元素，其余原样输出。 */
function ChangelogText({ text }: { text: string }) {
  const parts = text.split(/`([^`]*)`/g)
  return <>{parts.map((part, index) => index % 2 ? <code key={index}>{part}</code> : part)}</>
}

export function ChangelogDialog({ versions, onClose, label = '客戶端更新日誌', showLead = true }: {
  versions: readonly ChangelogVersion[]
  onClose: () => void
  /** 弹窗标题，应用与数据集两处日志共用此组件。 */
  label?: string
  /** 客户端更新日志保持简洁，不显示版本条目开头的数据快照说明。 */
  showLead?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const t = useUiText()
  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  // 不只依赖原生 close 事件复位状态：个别内嵌 WebView 不派发该事件，
  // 会留下「已关闭却无法再次打开」的弹窗，所以每条关闭路径都显式回调。
  const close = () => {
    dialog.current?.close()
    onClose()
  }

  return (
    <dialog ref={dialog} className="proof-dialog changelog-dialog" aria-label={t(label)}
      onClose={onClose} onCancel={close} onClick={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget) close()
      }}>
      <div className="proof-panel changelog-panel">
        <header>
          <History aria-hidden="true" size={17} />
          <h2>{t(label)}</h2>
          <button type="button" aria-label={t(`關閉${label}`)} onClick={close}><X size={18} /></button>
        </header>
        <div className="proof-body">
          <ol className="changelog-versions">
            {versions.map(version => (
              <li key={version.version} className="changelog-version">
                <h3>{version.version}<time dateTime={version.date}>{version.date}</time></h3>
                {showLead && version.lead && <p className="changelog-version__lead"><ChangelogText text={version.lead} /></p>}
                <ul>
                  {version.items.map((item, index): ReactNode => <li key={index}><ChangelogText text={item} /></li>)}
                </ul>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </dialog>
  )
}

export const CHANGELOG_VERSIONS: readonly ChangelogVersion[] = parseChangelog(changelogMarkdown)
