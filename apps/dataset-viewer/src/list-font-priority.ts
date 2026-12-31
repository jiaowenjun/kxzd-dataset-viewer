// 生僻字列表的字体与优先打开的详情共享带宽。只延迟尚未开始的下载。
let pending = 0
export function prioritizeDetail() {
  pending++
  let active = true
  return () => {
    if (active) pending--
    active = false
  }
}

// 详情包交接给原图时，两个 React effect 可能先清理再挂载。下一次检查再决定是否放行。
export function scheduleListFonts(activate: () => void) {
  const deadline = Date.now() + 2500
  function check() {
    if (pending && Date.now() < deadline) timer = setTimeout(check, 40)
    else activate()
  }
  let timer = setTimeout(check, 80)
  return () => clearTimeout(timer)
}
