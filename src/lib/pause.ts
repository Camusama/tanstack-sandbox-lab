/** 等一会儿。给了 signal 的，中途取消就报错 */
export const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done, fail) => {
    const stop = () => (clearTimeout(timer), fail(new Error('停下了')))
    const timer = setTimeout(() => (signal?.removeEventListener('abort', stop), done()), ms)
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
  })
