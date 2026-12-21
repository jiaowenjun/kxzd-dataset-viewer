import { useRef, useState } from 'react'

// 工具栏里的五个下拉菜单：顶栏的目录、搜索，标注栏的线框、文本，底部坞的缩放。
export type ToolbarMenu = 'toc' | 'search' | 'outline' | 'ocr' | 'zoom'

// 五个菜单互斥，同一时刻只开一个：某个菜单报来开合之后，开着的是哪一个。
// 开就换成它，原先开着的那个由此关掉；关只在开着的就是它自己时才清空。
export function nextOpenMenu(current: ToolbarMenu | null, menu: ToolbarMenu, open: boolean): ToolbarMenu | null {
  return open ? menu : current === menu ? null : current
}

// 工具栏里一个下拉菜单的受控开合，接 dataset-app.tsx 的 openMenu。
// 被别的菜单顶掉的那一次（open 由外面翻成 false）不是菜单自己发起的，Radix 不回调 onOpenChange，
// 卸载时却照样把焦点还给自己的按钮——那时焦点已经在新开的菜单里（搜索框里可能正在输入），抢回去那边的按键就落了空。
// 这里记下 Radix 报过的开合：它还报着开、内容却卸载了，就是被顶掉的，这一次不还焦点。
export function useToolbarMenu(open: boolean, onOpenChange: (open: boolean) => void, onCloseAutoFocus?: (event: Event) => void) {
  // Radix 报过的开合。
  const reported = useRef(false)
  // 每打开一次换一个 key，内容跟着重新挂载：上一个还没卸载（退出动画没走完）又被点开时，Radix 只是把旧内容翻回 open，
  // 不会重新把焦点放进来——那时焦点还在刚被顶掉的菜单里，等它卸载就落回 body，菜单开着方向键却去翻页。
  const [opened, setOpened] = useState(0)
  return {
    open,
    key: opened,
    onOpenChange: (next: boolean) => {
      // 已经开着时 Radix 再报开（如按钮上的方向键）不算新的一次。
      if (next && !open) setOpened(count => count + 1)
      reported.current = next
      onOpenChange(next)
    },
    onCloseAutoFocus: (event: Event) => {
      if (reported.current) return event.preventDefault()
      onCloseAutoFocus?.(event)
    },
  }
}
