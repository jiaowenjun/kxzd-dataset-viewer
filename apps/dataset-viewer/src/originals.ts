// One request at a time. A speculative transfer becomes the foreground request on page turn.
export function originalQueue(load: (url: string, signal: AbortSignal, speculative: boolean) => Promise<Blob>) {
  let slot: { url: string; controller: AbortController; pending: Promise<Blob> } | undefined

  function retain(url?: string) {
    if (!slot || slot.url === url) return
    slot.controller.abort()
    slot = undefined
  }

  function get(url: string, speculative = false) {
    retain(url)
    if (!slot) {
      const controller = new AbortController()
      const pending = load(url, controller.signal, speculative)
      slot = { url, controller, pending }
      pending.catch(() => { if (slot?.pending === pending) slot = undefined })
    }
    return slot.pending
  }
  return { get, retain }
}

export async function checkedJpeg(blob: Blob, expected: string | null) {
  if (expected && globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
    const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
    if (hex !== expected) throw new Error('高清原图摘要不符')
  }
  return blob
}
