import { bookmarkPanel } from '../BookmarkPanel'
import { ArtworkData } from '../crawl/CrawlResult'
import { EVT } from '../EVT'
import { lang } from '../Language'
import { loading } from '../Loading'
import { pageType } from '../PageType'
import { settings } from '../setting/Settings'
import { showOneTimeMsg } from '../ShowOneTimeMsg'
import { cacheWorkData } from '../store/CacheWorkData'
import { states } from '../store/States'
import { toast } from '../Toast'
import { Tools } from '../Tools'
import { DateFormat } from '../utils/DateFormat'
import { ImageViewerStage } from './ImageViewerStage'
import { ImageViewerToolbar } from './ImageViewerToolbar'

/** 打开中的查看器。关闭时整体丢弃 */
interface ImageViewerView {
  workId: string
  /** 作品里每张图片的大图 URL */
  urls: string[]
  /** 当前查看的图片索引 */
  index: number
  root: HTMLDivElement
  title: HTMLElement
  thumbnails: HTMLUListElement
  stage: ImageViewerStage
  toolbar: ImageViewerToolbar
  /** 关闭时用它移除所有事件监听 */
  controller: AbortController
  /** 打开前 body 的行内样式 padding-right，关闭时恢复 */
  bodyPaddingRight: string
}

/** 查看图片作品的大图。只在 PC 端使用
 *
 * 使用方法：
 * - imageViewer.open(作品id, 图片索引) 打开查看器。不传索引时显示上次查看的那一张
 * - imageViewer.close() 关闭查看器
 */
class ImageViewer {
  private view?: ImageViewerView

  /** 打开请求的序号。查看器只响应最后一次打开请求 */
  private requestId = 0

  /** 滚轮事件节流用的时间戳 */
  private lastWheelTime = 0

  /** 查看器打开时处理的按键（不带修饰键） */
  private readonly keyActions: Record<string, (view: ImageViewerView) => void> =
    {
      Escape: () => this.close(),
      ArrowLeft: (view) => this.show(view.index - 1),
      ArrowRight: (view) => this.show(view.index + 1),
      ArrowUp: (view) => view.stage.zoomStep(true),
      ArrowDown: (view) => view.stage.zoomStep(false),
      KeyF: (view) => view.stage.toggleOriginalSize(),
      KeyC: (view) => view.toolbar.downloadCurrent(),
      KeyD: (view) => view.toolbar.downloadWork(),
      KeyL: (view) => view.toolbar.copyLink(),
      KeyB: (view) => view.toolbar.addBookmark(),
    }

  public get isOpen() {
    return !!this.view
  }

  public async open(workId: string, index?: number) {
    const requestId = ++this.requestId
    const workData = await this.getWorkData(workId)
    if (!workData || requestId !== this.requestId) {
      return
    }

    this.destroy()
    this.view = this.createView(workData)
    states.imageViewerIsShow = true
    // 使用 || 是为了让 NaN 也回退到 0
    this.show((index ?? states.indexRecord[workId]) || 0)

    showOneTimeMsg.show(
      'tipImageViewer',
      lang.transl('_图片查看器的快捷键列表'),
      lang.transl('_图片查看器')
    )
  }

  public close() {
    // 同时取消还在获取数据的打开请求
    this.requestId++
    this.destroy()
  }

  /** 这次按键是否由查看器处理。全局快捷键模块会据此忽略相同的按键 */
  public ownsKey(ev: KeyboardEvent) {
    // 收藏面板打开时不响应，避免按键影响背后的查看器
    if (!this.view || bookmarkPanel.isOpen) {
      return false
    }
    if (ev.ctrlKey || ev.shiftKey || ev.altKey || ev.metaKey) {
      return false
    }
    // 用户可能正在输入文字，例如在查看器打开时调出了设置面板
    const target = ev.target as HTMLElement | null
    if (
      target?.tagName === 'INPUT' ||
      target?.tagName === 'TEXTAREA' ||
      target?.isContentEditable
    ) {
      return false
    }
    return Object.prototype.hasOwnProperty.call(this.keyActions, ev.code)
  }

  private async getWorkData(workId: string) {
    const needLoading = !cacheWorkData.get(workId, 'artwork')
    needLoading && (loading.show = true)
    try {
      const unlisted = pageType.type === pageType.list.Unlisted
      return await cacheWorkData.getWorkDataAsync(workId, 'artwork', unlisted)
    } catch {
      toast.error(lang.transl('_获取作品数据失败'))
    } finally {
      needLoading && (loading.show = false)
    }
  }

  private createView(workData: ArtworkData): ImageViewerView {
    const body = workData.body
    const controller = new AbortController()
    const { signal } = controller

    const root = document.createElement('div')
    root.className = 'ppd-imageViewer'
    root.innerHTML = `
    <div class="ppd-imageViewer-stage"></div>
    <button type="button" class="ppd-imageViewer-close">
      <svg class="icon" aria-hidden="true"><use xlink:href="#close"></use></svg>
    </button>
    <div class="ppd-imageViewer-footer">
      <div class="ppd-imageViewer-title-row">
        <div class="ppd-imageViewer-title"></div>
        <div class="ppd-imageViewer-progress" hidden></div>
      </div>
      <div class="ppd-imageViewer-toolbar">
        <button type="button" class="ppd-imageViewer-prev">
          <svg class="icon" aria-hidden="true"><use xlink:href="#arrow-up-2"></use></svg>
        </button>
        <button type="button" class="ppd-imageViewer-next">
          <svg class="icon" aria-hidden="true"><use xlink:href="#arrow-up-2"></use></svg>
        </button>
      </div>
      <div class="ppd-imageViewer-thumbnails"><ul></ul></div>
    </div>`

    const find = <T extends HTMLElement>(name: string) =>
      root.querySelector<T>(`.ppd-imageViewer-${name}`)!
    const footer = find('footer')
    const progress = find('progress')
    const toolbarElement = find('toolbar')
    const thumbnails = root.querySelector<HTMLUListElement>(
      '.ppd-imageViewer-thumbnails ul'
    )!

    const firstURL = body.urls[settings.magnifierSize] || body.urls.original
    const urls: string[] = []
    for (let i = 0; i < body.pageCount; i++) {
      urls.push(firstURL.replace('p0', 'p' + i))
      const thumb = Tools.convertThumbURLTo540px(
        body.urls.thumb.replace('p0', 'p' + i)
      )
      thumbnails.insertAdjacentHTML(
        'beforeend',
        `<li data-index="${i}"><img src="${thumb}" loading="lazy" alt=""></li>`
      )
    }
    if (body.pageCount === 1) {
      // 单图作品不显示缩略图，但保留占位，避免工具栏下移
      find('thumbnails').style.visibility = 'hidden'
    }

    document.body.append(root)

    const stage = new ImageViewerStage({
      element: find('stage'),
      footer,
      canSwipe: body.pageCount > 1,
      signal,
      onSize: (size) => {
        this.showTitle(workData, this.view!.urls[this.view!.index], size)
        // 动图：先用静态的第一帧完成布局，再在它的位置播放动画
        if (body.illustType === 2) {
          stage.playUgoira(body.id, settings.magnifierSize, {
            // 标题里的文件名改为实际播放的 zip 文件名
            onZipURL: (url) => this.showTitle(workData, url, size),
            onProgress: (value) => {
              progress.hidden = false
              progress.style.setProperty('--ppd-progress', value.toString())
            },
          })
        }
      },
      onLoad: () => this.preload(),
      onClickBlank: () => this.close(),
      onSwipe: (step) => this.show(this.view!.index + step),
      onOriginalSizeChange: (originalSize) =>
        this.view!.toolbar.setOriginalSizeActive(originalSize),
    })

    const toolbar = new ImageViewerToolbar({
      element: toolbarElement,
      workData,
      getIndex: () => this.view!.index,
      toggleOriginalSize: () => stage.toggleOriginalSize(),
    })

    find('close').addEventListener('click', () => this.close())
    find('prev').addEventListener('click', () =>
      this.show(this.view!.index - 1)
    )
    find('next').addEventListener('click', () =>
      this.show(this.view!.index + 1)
    )

    thumbnails.addEventListener('click', (ev) => {
      const li = (ev.target as HTMLElement).closest('li')
      if (li) {
        this.show(Number(li.dataset.index))
      }
    })

    // 点击工具栏里的其他按钮时，隐藏作品信息面板
    toolbarElement.addEventListener('click', (ev) => {
      const target = ev.target as HTMLElement
      if (!target.closest('#imageViewerDetailInfoBtn')) {
        EVT.fire('hideImageViewerDetailInfo')
      }
    })

    // 点击查看器里的按钮时不转移焦点，避免之后按空格或回车时重复触发按钮
    root.addEventListener('mousedown', (ev) => ev.preventDefault())
    root.addEventListener('wheel', (ev) => this.onWheel(ev), {
      passive: false,
    })

    window.addEventListener('keydown', (ev) => this.onKeyDown(ev), {
      capture: true,
      signal,
    })
    window.addEventListener(
      'resize',
      () => {
        stage.layout()
        this.centerThumbnail()
      },
      { signal }
    )
    // 一级快捷键 复制当前作品的信息
    window.addEventListener(
      EVT.list.commandCopyWorkInfo,
      () => toolbar.copyWorkInfo(),
      { signal }
    )

    // 打开期间禁止页面滚动。用 padding 补偿滚动条消失后的宽度，避免页面晃动
    const bodyPaddingRight = document.body.style.paddingRight
    const scrollbarWidth =
      window.innerWidth - document.documentElement.clientWidth
    if (scrollbarWidth > 0) {
      const padding = parseFloat(getComputedStyle(document.body).paddingRight)
      document.body.style.paddingRight = padding + scrollbarWidth + 'px'
    }
    document.body.classList.add('ppd-imageViewer-open')
    ;(document.activeElement as HTMLElement | null)?.blur?.()

    return {
      workId: body.id,
      urls,
      index: -1,
      root,
      title: find('title'),
      thumbnails,
      stage,
      toolbar,
      controller,
      bodyPaddingRight,
    }
  }

  private destroy() {
    const view = this.view
    if (!view) {
      return
    }
    this.view = undefined

    view.controller.abort()
    view.stage.removeImage()
    view.root.remove()
    document.body.classList.remove('ppd-imageViewer-open')
    document.body.style.paddingRight = view.bodyPaddingRight

    states.imageViewerIsShow = false
    EVT.fire('hideImageViewerDetailInfo')
  }

  /** 显示指定索引的图片。超出范围时首尾循环 */
  private show(index: number) {
    const view = this.view!
    const count = view.urls.length
    const next = ((index % count) + count) % count
    if (next === view.index) {
      return
    }
    view.index = next
    states.indexRecord[view.workId] = next

    view.title.textContent = ''
    view.thumbnails.querySelector('.active')?.classList.remove('active')
    view.thumbnails.children[next].classList.add('active')
    this.centerThumbnail()
    view.stage.load(view.urls[next])
  }

  /** 移动缩略图栏，让当前图片的缩略图居中 */
  private centerThumbnail() {
    const view = this.view!
    const active = view.thumbnails.children[view.index] as HTMLElement
    const offset =
      view.root.clientWidth / 2 - active.offsetLeft - active.offsetWidth / 2
    view.thumbnails.style.transform = `translateX(${offset}px)`
  }

  /** 在标题里显示上传日期、文件名和尺寸。文件名从 url 里提取 */
  private showTitle(
    workData: ArtworkData,
    url: string,
    { width, height }: { width: number; height: number }
  ) {
    const date = workData.body.uploadDate
      ? DateFormat.format(workData.body.uploadDate, settings.dateFormat)
      : ''
    const name = url.split('/').pop()
    this.view!.title.textContent =
      `${date} ${name} (${width} × ${height})`.trim()
  }

  /** 预加载下一张图片 */
  private preload() {
    const view = this.view!
    if (view.urls.length > 1) {
      new Image().src = view.urls[(view.index + 1) % view.urls.length]
    }
  }

  private onKeyDown(ev: KeyboardEvent) {
    if (!this.ownsKey(ev)) {
      return
    }
    // 阻止 Pixiv 响应这些按键，例如用方向键切换作品
    ev.preventDefault()
    ev.stopPropagation()
    this.keyActions[ev.code](this.view!)
  }

  /** 滚轮在图片上时缩放图片，在其他位置时切换图片 */
  private onWheel(ev: WheelEvent) {
    ev.preventDefault()
    if (ev.deltaY === 0 || ev.timeStamp - this.lastWheelTime < 50) {
      return
    }
    this.lastWheelTime = ev.timeStamp

    const view = this.view!
    if (view.stage.isImage(ev.target)) {
      view.stage.zoomStep(ev.deltaY < 0, { x: ev.clientX, y: ev.clientY })
    } else {
      this.show(view.index + (ev.deltaY > 0 ? 1 : -1))
    }
  }
}

const imageViewer = new ImageViewer()
export { imageViewer }
