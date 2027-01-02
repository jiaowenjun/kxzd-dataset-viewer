import outlines from './biansi-outlines.json'

// 《辨似》里同一字可能用不同字形示例。按页取原刻轮廓，原文仍在字格内供选取和检索。
const forms: Record<number, Record<string, string>> = outlines

export default function PrintedForm({ page, text }: { page: number; text: string }) {
  const path = forms[page]?.[text]
  return path ? <span className="m-printed">{text}
    <svg aria-hidden="true" viewBox="0 0 128 128"><path fill="currentColor" fillRule="evenodd" d={path} /></svg>
  </span> : text
}
