// 在开发站打开 /?page=312，用 Edge 的“呈现”面板分别模拟 reduce 和 no-preference。
// 控制台执行 await (await import('/test/scan-motion.browser.js')).checkScanMotion()
export async function checkScanMotion() {
  const toggle = document.querySelector('button[aria-label="文本"]')
  const scan = document.querySelector('.scan-pane')
  const paper = document.querySelector('.scan-paper')
  const pane = () => document.querySelector('.ocr-pane')
  const center = () => {
    const { left, width } = paper.getBoundingClientRect()
    return left + width / 2
  }
  if (!paper || !pane() || !toggle || toggle.disabled) throw new Error('请等待原图和 OCR 正文加载完成')
  const wide = matchMedia('(width > 720px)').matches
  const split = center()
  for (const opening of [false, true]) {
    const start = center()
    toggle.click()
    await Promise.resolve()
    const ocr = pane()
    const animations = [...scan.getAnimations(), ...(ocr?.getAnimations() ?? [])]
    if (wide) {
      // 两种系统偏好都应完整播放。按各自时间轴取中点，避免慢机器上定时采样错过过渡。
      for (const animation of animations) {
        const { delay, duration } = animation.effect.getTiming()
        const [wait, ms] = animation.effect.target === scan ? [0, 260] : opening ? [40, 220] : [0, 180]
        if (Math.round(delay) !== wait || Math.round(duration) !== ms) throw new Error('切栏过渡时长或延迟异常')
        animation.currentTime = delay + duration / 2
      }
      if (!ocr) throw new Error('OCR 面板在过渡结束前被卸载')
      const { opacity, translate } = getComputedStyle(ocr)
      if (!(opacity > 0 && opacity < 1)) throw new Error('OCR 面板没有淡入淡出')
      if (!(parseFloat(translate) > 0 && parseFloat(translate) < 16)) throw new Error('OCR 面板没有滑动')
      const middle = center()
      await Promise.all(animations.map(animation => animation.finished))
      if (!((middle - start) * (center() - middle) > 0)) throw new Error('原图没有经过中间位置')
    } else if (animations.length) {
      throw new Error('窄屏应直接切换')
    }
    // 淡出结束后 React 才会提交卸载，可能晚于同一帧的动画回调。
    const deadline = performance.now() + 1000
    while (Boolean(pane()) !== opening && performance.now() < deadline) await new Promise(requestAnimationFrame)
    if (Boolean(pane()) !== opening) throw new Error('OCR 面板显隐状态错误')
  }
  if (Math.abs(center() - split) > 1) throw new Error('恢复双栏后原图没有回到原位')
}
