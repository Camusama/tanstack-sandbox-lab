/** 同一个 key 的活排队一件一件做，前一件没做成也不耽误后一件 */
export function serial() {
  const last = new Map<string, Promise<unknown>>()
  return <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const next = (last.get(key) ?? Promise.resolve()).then(work, work)
    last.set(key, next)
    const forget = () => {
      if (last.get(key) === next) last.delete(key)
    }
    next.then(forget, forget)
    return next
  }
}
