import { PreviewUgoira } from '../PreviewUgoira'
import {
  Point,
  Size,
  Transform,
  clampScale,
  fitTransform,
  originalTransform,
  stepScale,
  zoomAt,
} from './ImageViewerMath'

export interface ImageViewerStageOptions {
  /** 大图区域的容器，铺满整个视口 */
  element: HTMLElement
  /** 底部栏。自适应布局时图片会避开它 */
  footer: HTMLElement
  /** 是否可以用触摸滑动切换图片（作品里有多张图片时） */
  canSwipe: boolean
  /** 查看器关闭时，用它移除事件监听 */
  signal: AbortSignal
  /** 拿到图片的原始尺寸时调用 */
  onSize: (size: Size) => void
  /** 图片加载完成时调用 */
  onLoad: () => void
  /** 点击图片外的空白处时调用 */
  onClickBlank: () => void
  /** 触摸滑动切换图片时调用，step 为 -1 或 1 */
  onSwipe: (step: number) => void
  /** 进入或退出 1:1 模式时调用 */
  onOriginalSizeChange: (originalSize: boolean) => void
}

/** 图片查看器的大图区域：加载图片、布局、缩放、拖动、触摸手势 */
class ImageViewerStage {
  constructor(options: ImageViewerStageOptions) {
    this.options = options
    this.bindEvents()
  }

  private readonly options: ImageViewerStageOptions

  /** 当前显示的图片元素 */
  public image?: HTMLImageElement

  /** 播放动图的模块。当前图片是静态图片时为 undefined */
  private ugoira?: PreviewUgoira

  /** 是否已经按当前图片的尺寸完成了布局 */
  private ready = false

  /** 是否处于 1:1 模式。切换图片后保持 */
  private originalSize = false

  private transform: Transform = { scale: 1, x: 0, y: 0 }

  /** 当前按住的指针及其最新位置 */
  private pointers = new Map<number, Point>()

  /** 本次按下的起始位置 */
  private start: Point = { x: 0, y: 0 }

  /** 本次按下后是否发生过拖动。拖动后松开不算点击 */
  private moved = false

  /** 本次是否在图片外的空白处按下 */
  private pressedOnBlank = false

  /** 本次触摸手势是否用于滑动切换图片 */
  private swiping = false

  /** 显示一张图片，替换掉当前的图片 */
  public load(url: string) {
    this.removeImage()

    const image = document.createElement('img')
    image.alt = ''
    image.draggable = false
    image.style.visibility = 'hidden'
    this.image = image
    this.options.element.classList.add('loading')

    image.addEventListener('load', () => {
      if (image !== this.image) {
        return
      }
      this.showImage()
      this.options.element.classList.remove('loading')
      this.options.onLoad()
    })
    image.addEventListener('error', () => {
      if (image === this.image) {
        this.options.element.classList.remove('loading')
      }
    })

    image.src = url
    this.options.element.append(image)
    this.waitForSize(image)
  }

  /** 在当前图片的位置播放动图。开始播放后，动图的画布会代替图片
   *
   * 画布使用和图片相同的布局，所以缩放、拖动等操作对它同样有效。需要在拿到图片尺寸之后调用
   */
  public playUgoira(
    workId: string,
    size: 'original' | 'regular',
    callbacks: Required<Pick<PreviewUgoira, 'onZipURL' | 'onProgress'>>
  ) {
    this.ugoira = new PreviewUgoira(
      workId,
      this.options.element,
      this.image!,
      size
    )
    this.ugoira.onZipURL = callbacks.onZipURL
    this.ugoira.onProgress = callbacks.onProgress
  }

  /** 事件目标是否是当前的图片，或代替它显示的动图画布 */
  public isImage(target: EventTarget | null) {
    return (
      target !== null &&
      (target === this.image || target === this.ugoira?.canvas)
    )
  }

  /** 移除当前图片（和动图），并取消未完成的请求 */
  public removeImage() {
    this.ugoira?.destroy()
    this.ugoira = undefined

    const image = this.image
    this.image = undefined
    this.ready = false
    if (image) {
      image.src = ''
      image.remove()
    }
  }

  /** 按当前模式重新布局 */
  public layout() {
    if (!this.ready) {
      return
    }
    const fn = this.originalSize ? originalTransform : fitTransform
    this.apply(fn(this.imageSize(), this.viewport(), this.footerHeight()))
  }

  /** 切换 1:1 模式 */
  public toggleOriginalSize() {
    this.originalSize = !this.originalSize
    this.options.onOriginalSizeChange(this.originalSize)
    if (!this.ready) {
      return
    }
    if (!this.originalSize) {
      this.layout()
      return
    }
    // 进入 1:1 时以图片当前的中心缩放，保留用户拖动后的位置
    this.apply(
      originalTransform(
        this.imageSize(),
        this.viewport(),
        this.footerHeight(),
        this.imageCenter()
      )
    )
  }

  /** 放大或缩小一步。point 是缩放中心，默认为图片中心 */
  public zoomStep(zoomIn: boolean, point?: Point) {
    if (!this.ready) {
      return
    }
    const scale = stepScale(this.transform.scale, zoomIn)
    this.apply(zoomAt(this.transform, scale, point ?? this.imageCenter()))
  }

  /** 图片加载过程中，一旦知道了原始尺寸就按最终布局显示，避免加载完成后画面跳动 */
  private waitForSize(image: HTMLImageElement) {
    if (image !== this.image || this.ready) {
      return
    }
    if (image.naturalWidth > 0) {
      this.showImage()
    } else if (!image.complete) {
      window.requestAnimationFrame(() => this.waitForSize(image))
    }
  }

  private showImage() {
    if (this.ready || !this.image) {
      return
    }
    this.ready = true
    // 先显示标题等内容，它们可能影响底部栏的高度
    this.options.onSize(this.imageSize())
    this.layout()
    this.image.style.visibility = ''
  }

  private imageSize(): Size {
    return {
      width: this.image!.naturalWidth,
      height: this.image!.naturalHeight,
    }
  }

  private viewport(): Size {
    return {
      width: this.options.element.clientWidth,
      height: this.options.element.clientHeight,
    }
  }

  private footerHeight() {
    return this.options.footer.offsetHeight
  }

  private imageCenter(): Point {
    const { width, height } = this.imageSize()
    const { x, y, scale } = this.transform
    return { x: x + (width * scale) / 2, y: y + (height * scale) / 2 }
  }

  private apply(transform: Transform) {
    this.transform = transform
    const { width, height } = this.imageSize()
    // 动图的画布此时可能还没有添加到页面上，样式依然会在添加后生效
    for (const element of [this.image!, this.ugoira?.canvas]) {
      if (!element) {
        continue
      }
      // 用宽高控制大小、用 translate 控制位置。不使用 scale()，避免大图模糊
      element.style.width = width * transform.scale + 'px'
      element.style.height = height * transform.scale + 'px'
      element.style.transform = `translate(${transform.x}px, ${transform.y}px)`
    }
  }

  /** 图片是否完整地显示在视口内 */
  private isImageInViewport() {
    if (!this.ready) {
      return false
    }
    const { width, height } = this.imageSize()
    const viewport = this.viewport()
    const { x, y, scale } = this.transform
    return (
      x >= 0 &&
      y >= 0 &&
      x + width * scale <= viewport.width &&
      y + height * scale <= viewport.height
    )
  }

  private bindEvents() {
    const { element, signal } = this.options
    element.addEventListener('pointerdown', (ev) => this.onPointerDown(ev), {
      signal,
    })
    // 移动和松开监听在 window 上，这样指针移到底部栏或窗口外时也能继续处理
    window.addEventListener('pointermove', (ev) => this.onPointerMove(ev), {
      signal,
    })
    for (const type of ['pointerup', 'pointercancel'] as const) {
      window.addEventListener(
        type,
        (ev) => this.pointers.delete(ev.pointerId),
        { signal }
      )
    }

    element.addEventListener(
      'click',
      (ev) => {
        // 只有在空白处按下并松开、期间没有拖动，才算点击空白处
        if (ev.target === element && this.pressedOnBlank && !this.moved) {
          this.options.onClickBlank()
        }
      },
      { signal }
    )

    element.addEventListener(
      'dblclick',
      (ev) => {
        if (this.isImage(ev.target)) {
          this.toggleOriginalSize()
        }
      },
      { signal }
    )
  }

  private onPointerDown(ev: PointerEvent) {
    this.pressedOnBlank = ev.target === this.options.element
    if (ev.button !== 0 || ev.ctrlKey) {
      return
    }
    // 阻止鼠标拖动图片、选择文字。触摸由样式里的 touch-action: none 处理，
    // 不能在这里阻止默认行为，否则点按和双击不会产生 click、dblclick 事件
    if (ev.pointerType !== 'touch') {
      ev.preventDefault()
    }

    const point = { x: ev.clientX, y: ev.clientY }
    if (this.pointers.size === 0) {
      this.start = point
      this.moved = false
    }
    this.pointers.set(ev.pointerId, point)
    if (this.pointers.size > 1) {
      this.moved = true
    }

    this.swiping =
      ev.pointerType === 'touch' &&
      this.pointers.size === 1 &&
      this.options.canSwipe &&
      this.isImageInViewport()
  }

  private onPointerMove(ev: PointerEvent) {
    const previous = this.pointers.get(ev.pointerId)
    if (!previous) {
      return
    }
    const point = { x: ev.clientX, y: ev.clientY }

    if (this.pointers.size > 1) {
      this.pinch(ev.pointerId, point)
      return
    }

    this.pointers.set(ev.pointerId, point)
    const dx = point.x - this.start.x
    const dy = point.y - this.start.y
    if (Math.hypot(dx, dy) > 5) {
      this.moved = true
    }

    if (this.swiping) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
        // 一次手势只切换一张图片
        this.swiping = false
        this.pointers.clear()
        this.options.onSwipe(dx > 0 ? -1 : 1)
      }
      return
    }

    if (this.ready) {
      this.apply({
        scale: this.transform.scale,
        x: this.transform.x + point.x - previous.x,
        y: this.transform.y + point.y - previous.y,
      })
    }
  }

  /** 双指缩放：按两指距离的变化缩放，并跟随两指中点移动 */
  private pinch(pointerId: number, point: Point) {
    const [a, b] = this.pointers.values()
    this.pointers.set(pointerId, point)
    const [c, d] = this.pointers.values()

    const oldDistance = Math.hypot(a.x - b.x, a.y - b.y)
    if (!this.ready || oldDistance === 0) {
      return
    }
    const newDistance = Math.hypot(c.x - d.x, c.y - d.y)
    const oldCenter = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    const newCenter = { x: (c.x + d.x) / 2, y: (c.y + d.y) / 2 }

    const scale = clampScale((this.transform.scale * newDistance) / oldDistance)
    const next = zoomAt(this.transform, scale, oldCenter)
    this.apply({
      scale,
      x: next.x + newCenter.x - oldCenter.x,
      y: next.y + newCenter.y - oldCenter.y,
    })
  }
}

export { ImageViewerStage }
