import { useEffect } from 'react'

/** 疑误文本与生僻字都用刻本栈（GujiLarge 优先、武英殿平面兜底）显示生僻字。Guji 字体不在打包的 CSS 里，只有 fonts.css 声明，阅读器由 usePageFonts 挂载，非阅读页要自己挂。 */
export function useGujiFonts() {
  useEffect(() => {
    const sheet = document.createElement('link')
    sheet.rel = 'stylesheet'
    sheet.href = import.meta.env.BASE_URL + 'fonts.css'
    document.head.append(sheet)
    return () => sheet.remove()
  }, [])
}
