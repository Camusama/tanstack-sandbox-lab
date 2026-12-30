/**
 * 裸网址后面紧跟 ** 或中文时，GFM 会把后面的字也算进网址，点开就是错的。
 * 给这种网址套上 <>，边界就清楚了。写成 [字](网址) 的不受影响。
 */
export const fenceUrls = (text: string) =>
  text.replace(/https?:\/\/[^\s<>()*`"'\u0080-\uffff]+(?=\*\*|[\u0080-\uffff])/g, '<$&>')
