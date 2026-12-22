// 鼠标离开边缘和控件、触屏松手后，延迟 2 秒回到阅读态。
const CONTROL_EDGE = 60
const READING_DELAY = 2000
const CONTROLS = '.dataset-topbar, .page-float, .page-bottom'

export function watchReadingControls(shell: HTMLElement, setControl: (visible: boolean) => void) {
  const doc = shell.ownerDocument
  const view = doc.defaultView!
  let timer: number | undefined
  const cancelHide = () => {
    view.clearTimeout(timer)
    timer = undefined
  }
  const hideLater = () => {
    timer ??= view.setTimeout(() => {
      timer = undefined
      // 触屏也可能接着键盘。保留键盘导航的焦点，点按留下的焦点则移回阅读区。
      const active = doc.activeElement
      if (active?.closest(CONTROLS)) {
        if (active.matches(':focus-visible')) return
        shell.focus({ preventScroll: true })
      }
      setControl(false)
    }, READING_DELAY)
  }
  // 触屏没有悬停。等松手再显示，避免按下时移动页码或让新出现的按钮接到这次触摸。
  const touch = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') return
    cancelHide()
    if (event.type === 'pointerdown') return
    // 浏览器接管滚动手势时会发 pointercancel，不唤起已隐藏的控件。
    if (event.type === 'pointerup') setControl(true)
    hideLater()
  }
  const move = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return
    const { clientX: x, clientY: y } = event
    const onEdge = x < CONTROL_EDGE || y < CONTROL_EDGE || x > view.innerWidth - CONTROL_EDGE || y > view.innerHeight - CONTROL_EDGE
    if (onEdge || (event.target instanceof view.Element && event.target.closest(CONTROLS))) {
      cancelHide()
      setControl(true)
    } else hideLater()
  }
  // 指针离开窗口同样算离开边缘区域，否则控件会一直停在控制态。
  const exit = (event: PointerEvent) => { if (event.pointerType === 'mouse') hideLater() }
  if (view.navigator.maxTouchPoints > 0 || view.matchMedia('(any-pointer: coarse)').matches) hideLater()
  view.addEventListener('pointerdown', touch, true)
  view.addEventListener('pointerup', touch, true)
  view.addEventListener('pointercancel', touch, true)
  view.addEventListener('pointermove', move)
  doc.documentElement.addEventListener('pointerleave', exit)
  return () => {
    cancelHide()
    view.removeEventListener('pointerdown', touch, true)
    view.removeEventListener('pointerup', touch, true)
    view.removeEventListener('pointercancel', touch, true)
    view.removeEventListener('pointermove', move)
    doc.documentElement.removeEventListener('pointerleave', exit)
  }
}
