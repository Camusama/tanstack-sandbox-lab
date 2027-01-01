/** 几月几日几点几分 */
export const shortTime = (at: number) =>
  new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** 几点几分几秒 */
export const clock = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false })

/** 用了多久 */
export const took = (ms: number) => (ms < 1000 ? `${ms} 毫秒` : `${(ms / 1000).toFixed(1)} 秒`)
