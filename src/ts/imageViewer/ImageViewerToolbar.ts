import { bookmark } from '../Bookmark'
import { bookmarkPanel } from '../BookmarkPanel'
import { Colors } from '../Colors'
import { copyWorkInfo } from '../CopyWorkInfo'
import { ArtworkData } from '../crawl/CrawlResult'
import { downloadOnClickBookmark } from '../download/DownloadOnClickBookmark'
import { EVT } from '../EVT'
import { lang } from '../Language'
import { likeWork } from '../LikeWork'
import { msgBox } from '../MsgBox'
import { settings } from '../setting/Settings'
import { toast } from '../Toast'

export interface ImageViewerToolbarOptions {
  /** 放置按钮的容器 */
  element: HTMLElement
  workData: ArtworkData
  /** 当前查看的图片索引 */
  getIndex: () => number
  toggleOriginalSize: () => void
}

/** 图片查看器底部的功能按钮 */
class ImageViewerToolbar {
  constructor(options: ImageViewerToolbarOptions) {
    this.options = options
    this.workId = options.workData.body.id
    this.createButtons()
  }

  private readonly options: ImageViewerToolbarOptions
  private readonly workId: string
  private originalSizeBtn!: HTMLButtonElement
  private likeBtn!: HTMLButtonElement
  private bookmarkBtn!: HTMLButtonElement

  private createButtons() {
    const { workData } = this.options

    this.originalSizeBtn = this.addButton(
      'imageViewer1To1Btn',
      lang.transl('_原始尺寸') + ' (F)',
      '1:1',
      () => this.options.toggleOriginalSize()
    )

    const infoBtn = this.addButton(
      'imageViewerDetailInfoBtn',
      lang.transl('_查看作品信息'),
      this.icon('info'),
      () =>
        EVT.fire('toggleImageViewerDetailInfo', {
          anchor: infoBtn,
          workData,
        })
    )

    this.addButton(
      'imageViewerCopyWorkLinkBtn',
      lang.transl('_复制作品链接') + ' (L)',
      this.icon('link'),
      () => this.copyLink()
    )

    this.addButton(
      'imageViewerCopyBtn',
      lang.transl('_复制摘要数据'),
      this.icon('copy'),
      () => this.copyWorkInfo()
    )

    this.likeBtn = this.addButton(
      'imageViewerLikeBtn',
      lang.transl('_点赞'),
      this.icon('like-line'),
      () => this.like()
    )
    this.likeBtn.classList.toggle('liked', !!workData.body.likeData)

    this.bookmarkBtn = this.addButton(
      'imageViewerBookmarkBtn',
      lang.transl('_收藏') + ' (B)',
      '✩',
      // 通过点击按钮收藏时，确认之后同时下载这个作品
      () => this.addBookmark(() => downloadOnClickBookmark.send(this.workId))
    )
    this.bookmarkBtn.classList.toggle(
      'bookmarked',
      workData.body.bookmarkData !== null
    )

    this.addButton(
      'imageViewerDownloadCurrentImageBtn',
      lang.transl('_下载这张图片') + ' (C)',
      '↓',
      () => this.downloadCurrent()
    )

    this.addButton(
      'imageViewerDownloadBtn',
      lang.transl('_下载这个作品') + ' (D)',
      '↓↓↓',
      () => this.downloadWork()
    )
  }

  private icon(name: string) {
    return `<svg class="icon" aria-hidden="true"><use xlink:href="#${name}"></use></svg>`
  }

  private addButton(
    id: string,
    title: string,
    content: string,
    onClick: () => void
  ) {
    const button = document.createElement('button')
    button.type = 'button'
    button.id = id
    button.title = title
    button.innerHTML = content
    button.addEventListener('click', onClick)
    this.options.element.append(button)
    return button
  }

  /** 让 1:1 按钮显示当前是否处于 1:1 模式 */
  public setOriginalSizeActive(active: boolean) {
    this.originalSizeBtn.classList.toggle('active', active)
  }

  /** 下载当前查看的图片 */
  public downloadCurrent() {
    this.download(this.options.getIndex())
  }

  /** 下载这个作品 */
  public downloadWork() {
    this.download()
  }

  /** 下载作品。传入 index 时只下载这一张图片 */
  private download(index?: number) {
    EVT.fire('crawlIdList', [
      {
        id: this.workId,
        type: 'illusts',
        downloadIndexes:
          index !== undefined && this.options.workData.body.pageCount > 1
            ? [index]
            : undefined,
      },
    ])
  }

  public copyLink() {
    navigator.clipboard.writeText(
      `https://www.pixiv.net/artworks/${this.workId}`
    )
    toast.success(lang.transl('_已复制作品链接'))
  }

  public copyWorkInfo() {
    copyWorkInfo.receive(
      { id: this.workId, type: 'illusts' },
      this.options.getIndex()
    )
  }

  private async like() {
    const liked = await likeWork.like(this.workId, 'illusts')
    if (liked) {
      this.likeBtn.classList.add('liked')
    }
  }

  /** 收藏这个作品
   *
   * @param onConfirmed 用户确认收藏之后（没有显示收藏面板时，就是开始收藏之前）调用。
   * 此时还没有发送收藏请求；用户取消了收藏面板时不会调用它。
   */
  public async addBookmark(onConfirmed?: () => void) {
    const { workData } = this.options
    // 按照“是否添加标签”设置来决定使用原始标签还是翻译后的标签
    let tags = bookmark.getTagsBySetting(workData)
    let restrict: boolean | undefined = undefined
    // 是否添加标签。不指定时使用“是否添加标签”设置的值
    let needAddTag: boolean | undefined = undefined

    // 启用了收藏面板时，先显示面板，等用户在面板上确认之后再收藏
    if (settings.showBookmarkPanel) {
      const option = await bookmarkPanel.show(this.workId, 'illusts', workData)
      if (!option) {
        return
      }
      tags = option.tags
      restrict = option.restrict
      needAddTag = true
    }

    onConfirmed?.()

    toast.show(lang.transl('_收藏'), {
      bgColor: Colors.bgBlue,
    })

    const status = await bookmark.add(
      this.workId,
      'illusts',
      tags,
      needAddTag,
      restrict
    )

    if (status === 200) {
      toast.success(lang.transl('_已收藏'))
      this.bookmarkBtn.classList.add('bookmarked')
    } else {
      const msg = lang.transl('_添加收藏失败')
      msgBox.error(msg)
      toast.error(msg)
    }
  }
}

export { ImageViewerToolbar }
