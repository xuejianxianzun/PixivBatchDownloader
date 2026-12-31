// 图片查看器的布局和缩放计算。纯函数，不依赖其他模块

export interface Size {
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/** 图片的显示状态：左上角相对于视口的位置，以及缩放比例 */
export interface Transform extends Point {
  scale: number
}

/** 最小缩放比例 */
const minScale = 0.01
/** 最大缩放比例 */
const maxScale = 100
/** 自适应模式下，图片最多占用可用区域的比例 */
const fitRatio = 0.9
/** 滚轮和方向键每次缩放的倍数 */
const stepRatio = 1.1

/** 把缩放比例限制在允许的范围内 */
export function clampScale(scale: number) {
  return Math.min(Math.max(scale, minScale), maxScale)
}

/** 滚轮和方向键的单步缩放。接近 100% 时吸附到 100%，方便用户回到原始尺寸 */
export function stepScale(scale: number, zoomIn: boolean) {
  const next = clampScale(zoomIn ? scale * stepRatio : scale / stepRatio)
  return next > 0.95 && next < 1.05 ? 1 : next
}

/** 图片可用区域的高度：视口减去底部栏 */
function areaHeight(viewport: Size, footerHeight: number) {
  return Math.max(viewport.height - footerHeight, 1)
}

/** 自适应布局：完整显示在底部栏上方并居中。小图不放大 */
export function fitTransform(
  image: Size,
  viewport: Size,
  footerHeight: number
): Transform {
  const height = areaHeight(viewport, footerHeight)
  const scale = Math.min(
    1,
    fitRatio * Math.min(viewport.width / image.width, height / image.height)
  )
  return {
    scale,
    x: (viewport.width - image.width * scale) / 2,
    y: (height - image.height * scale) / 2,
  }
}

/** 1:1 布局：图片以 center 为中心显示（默认是底部栏上方区域的中心）。
 *
 * 图片高度超出底部栏上方区域时，从顶部开始显示 */
export function originalTransform(
  image: Size,
  viewport: Size,
  footerHeight: number,
  center?: Point
): Transform {
  const height = areaHeight(viewport, footerHeight)
  const { x, y } = center ?? { x: viewport.width / 2, y: height / 2 }
  return {
    scale: 1,
    x: x - image.width / 2,
    y: image.height > height ? 0 : y - image.height / 2,
  }
}

/** 缩放到指定比例，并保持 point 处的图片内容位置不变 */
export function zoomAt(
  transform: Transform,
  scale: number,
  point: Point
): Transform {
  const factor = scale / transform.scale
  return {
    scale,
    x: point.x - (point.x - transform.x) * factor,
    y: point.y - (point.y - transform.y) * factor,
  }
}
