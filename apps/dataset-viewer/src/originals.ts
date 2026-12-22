// One request at a time. A speculative transfer becomes the foreground request on page turn.
export function originalQueue(load: (url: string, signal: AbortSignal, speculative: boolean) => Promise<Blob>) {
  return singleRequest(load)
}

export function singleRequest<K, T>(load: (key: K, signal: AbortSignal, speculative: boolean) => Promise<T>) {
  let slot: { key: K; controller: AbortController; pending: Promise<T> } | undefined

  function retain(key?: K) {
    if (!slot || slot.key === key) return
    slot.controller.abort()
    slot = undefined
  }

  function get(key: K, speculative = false) {
    retain(key)
    if (!slot) {
      const controller = new AbortController()
      const pending = load(key, controller.signal, speculative)
      slot = { key, controller, pending }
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
