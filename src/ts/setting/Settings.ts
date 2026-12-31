// settings 保存了下载器的所有设置项。这些设置都是可以被用户修改的

// 获取设置项的值：
// settings[name]

// 修改设置项的值：
// setSetting(name, value)

// 本模块会触发 3 个事件：

// EVT.list.settingChange
// 当任意一个设置项被赋值时触发（不会区分值是否发生了变化）。这可能是由下载器触发的，也可能是用户触发的。例如：
// - 每当用户打开或刷新一个标签页时，下载器会执行设置初始化，在此过程中每个设置项都会触发一次 settingChange 事件
// - 重置设置时
// - 导入设置时
// - 用户修改任意一个设置时
// 事件的参数里会传递这个设置项的名称和值，可以通过 ev.detail.data 获取，格式如：
// {name: string, value: any}
// 如果要监听特定的设置项，应该使用参数的 name 来判断触发事件的设置项是否是自己需要的设置项
// 如果不依赖于特定设置项，则应该考虑使用节流或者防抖来限制该事件的回调函数的执行频率，以免造成性能问题
// 示例：
// window.addEventListener(EVT.list.settingChange, (ev: CustomEventInit) => {
//   const data = ev.detail.data as any
//   if (data.name === 'abc') { }
//   if (data.value) { }
// })

// EVT.list.settingInitialized
// 每当用户打开或刷新一个标签页时，下载器会读取之前储存的设置，然后执行设置初始化。
// 在此过程中每个设置项都会从默认值变成储存的值（如果没有储存的设置，则使用默认值），并触发一次 settingChange 事件
// 当所有设置都初始化完毕后，触发一次 settingInitialized 事件
// 在内容脚本的生命周期里，这个事件只会触发一次。可以理解为在一个标签页里只会触发一次，除非用户刷新了该标签页才会再次触发
// PS：重置设置不会触发这个事件
// 使用说明：
// - 如果其他模块在初始化时依赖多个设置项，建议绑定这个事件，以确保所有设置都已经恢复了储存的值
// - 如果需要在设置初始化之后执行动作，可以绑定这个事件，也可以 await states.waitSettingInitialized()
// - 如果需要判断初始化是否已经完成，可以使用 states.settingInitialized

// EVT.list.resetSettingsEnd
// 会被两种操作触发：
// 1. 重置设置
// 2. 导入设置
// 在执行上面两种操作的过程中，每个设置项都会触发一次 settingChange 事件
// 最后会触发一次 resetSettingsEnd 事件

// 持久化保存的数据只有一份，保存在 browser.storage.local 里
// 所以当页面刷新时，或者打开新的页面时，会加载设置数据。如果用户打开了多个标签页，每个标签页里的内容脚本都会保存一份设置副本。
// 该模块监听了 browser.storage.onChanged 事件。当用户在任意标签页里修改设置之后，其他标签页都可以感知到变化，并根据 settingsAcrossDifferentTabs 设置决定是否同步这些变化

import browser from 'webextension-polyfill'
import { EVT } from '../EVT'
import { Utils } from '../utils/Utils'
import { convertOldSettings } from './ConvertOldSettings'
import { msgBox } from '../MsgBox'
import { Config } from '../Config'
import { secretSignal } from '../utils/SecretSignal'
import { toast } from '../Toast'
import { lang } from '../Language'
import { PageName } from '../PageType'
import { ppdTask } from '../PPDTask'
import { Tools } from '../Tools'
import { SendDownload } from '../download/SendDownload'
import { PageIds } from './SettingsPanelTypes'

/** 含有自己的设置项的一级分类页面的 id。
 * 排除了「首页」「帮助」「搜索」这些自己本身没有设置项的页面（它们里面只可能显示来自其他分类的设置）。
 * 它是 PageIds 的子集 */
export type OptionCategoryLevel1 = Exclude<
  (typeof PageIds)[number],
  'home' | 'help' | 'search'
>

/** 保存每个可折叠区域的展开/折叠状态 */
type ExpandedCards = {
  // 一级导航分类的名称：home（主页是个单独的分类）、filter、naming、download、enhance、general（这些是设置项的分类）。
  // 备注：不需要保存 search 里的状态。
  [key in OptionCategoryLevel1 | 'home']?: {
    // 二级分类的展开/折叠状态。true 为展开，false 为折叠
    [key: string]: boolean
  }
}

export interface BlockTagsForSpecificUserItem {
  uid: number
  user?: string
  tags: string[]
}

/** “常用的标签”里的一项：一个标签及其使用次数 */
export interface BookmarkPanelCommonTag {
  tag: string
  count: number
}

/** 一个快捷键组合。key 为 KeyboardEvent.code（如 'KeyX'、'Digit1'），未设置时为空字符串 */
export interface HotkeyCombo {
  key: string
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
}

/** 可被用户自定义的 9 个一级快捷键对应的命令名 */
// 如果修改了一个命令的名字，那么需要处理对旧设置的兼容性。要避免一个命令同时存在新旧两个名字，因为这可能导致这个命令不能正常派发。
export type HotkeyCommand =
  | 'commandToggleSettingsPanel'
  | 'commandStartDefaultCrawl'
  | 'commandToggleLogArea'
  | 'commandToggleSelectWork'
  | 'commandToggleExcludeWork'
  | 'commandTogglePreviewWork'
  | 'commandQuickDownload'
  | 'commandQuickBookmark'
  | 'commandCopyWorkInfo'

/** 命令名到快捷键组合的映射，用户未设置的命令不会出现在这里 */
export type HotkeyMap = Partial<Record<HotkeyCommand, HotkeyCombo>>

/** 一级快捷键的默认键位，供设置初始值与“重置为默认”使用 */
export const defaultHotkeys: HotkeyMap = {
  commandToggleSettingsPanel: {
    key: 'KeyX',
    ctrl: false,
    alt: true,
    shift: false,
    meta: false,
  },
  commandStartDefaultCrawl: {
    key: 'KeyZ',
    ctrl: false,
    alt: true,
    shift: false,
    meta: false,
  },
  commandToggleLogArea: {
    key: 'KeyL',
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
  },
  commandToggleSelectWork: {
    key: 'KeyS',
    ctrl: false,
    alt: true,
    shift: false,
    meta: false,
  },
  commandToggleExcludeWork: {
    key: 'KeyE',
    ctrl: false,
    alt: true,
    shift: false,
    meta: false,
  },
  commandTogglePreviewWork: {
    key: 'KeyP',
    ctrl: false,
    alt: true,
    shift: false,
    meta: false,
  },
  commandQuickDownload: {
    key: 'KeyQ',
    ctrl: false,
    alt: true,
    shift: false,
    meta: false,
  },
  commandQuickBookmark: {
    key: 'KeyB',
    ctrl: false,
    alt: true,
    shift: false,
    meta: false,
  },
  commandCopyWorkInfo: {
    key: 'KeyC',
    ctrl: false,
    alt: true,
    shift: false,
    meta: false,
  },
}

type SettingValue =
  | string
  | number
  | boolean
  | string[]
  | number[]
  | object[]
  | { [key: number]: string }
  | Map<string, string>
  | { [key in PageName]: CrawlNumberConfig }
  | HotkeyMap

export interface SettingChangeData {
  name: SettingKeys
  value: SettingValue
}

type CrawlNumberConfig = {
  /**是否显示“抓取多少作品” */
  work: boolean
  /**是否显示“抓取多少页面” */
  page: boolean
  /**作品/页数的最小值 */
  min: number
  /**作品/页数的最大值 */
  max: number
  /**储存默认值和用户修改后的值 */
  value: number
  /**显示可用范围的提示信息 */
  tip: string
}

type PageEntry = [PageName, any]

// 注意：设置里不能使用 Map，因为把设置保存在 storage 里时会序列化
// 如果使用 Map，会被转换为 `Object {}`，导致错误
interface XzSetting {
  crawlNumber: { [key in PageName]: CrawlNumberConfig }
  onlyCrawlFirstFewImagesSwitch: boolean
  onlyCrawlFirstFewImagesCount: number
  multiImageWorkImageLimitSwitch: boolean
  multiImageWorkImageLimit: number
  downType0: boolean
  downType1: boolean
  downType2: boolean
  downType3: boolean
  downSingleImg: boolean
  downMultiImg: boolean
  downColorImg: boolean
  downBlackWhiteImg: boolean
  /** 是否下载 JPG 格式的图片 */
  downJPGImg: boolean
  /** 是否下载 PNG 格式的图片 */
  downPNGImg: boolean
  /** 非白色像素里，有颜色的像素的占比超过这个值时，就认为它是彩色图片。取值范围 1 - 100 */
  coloredRatio: number
  downNotBookmarked: boolean
  downBookmarked: boolean
  /** 该设置仅为保留兼容性而存在。新设置会从它里面继承用户以前保存的动图转换格式 */
  ugoiraSaveAs: 'webm' | 'webp' | 'gif' | 'zip' | 'apng'
  ugoiraSaveAsWebM: boolean
  ugoiraSaveAsWebP: boolean
  ugoiraSaveAsGIF: boolean
  ugoiraSaveAsAPNG: boolean
  ugoiraSaveAsZIP: boolean
  ugoiraSaveAsUgoira: boolean
  animatedWebPQuality: 'lossy' | 'lossless'
  saveThumbnailForUgoira: boolean
  convertUgoiraThread: number
  needTagSwitch: boolean
  notNeedTagSwitch: boolean
  needTag: string[]
  /** 是否启用全字匹配模式。关闭时不检查全字匹配的标签列表 */
  notNeedTagWholeSwitch: boolean
  /** 全字匹配模式下要排除的标签。作品的标签与这里的标签完全相同时，排除这个作品 */
  notNeedTagWhole: string[]
  /** 是否启用部分匹配模式。关闭时不检查部分匹配的标签列表 */
  notNeedTagPartialSwitch: boolean
  /** 部分匹配模式下要排除的标签。作品的标签包含这里的标签时，排除这个作品 */
  notNeedTagPartial: string[]
  autoStartDownload: boolean
  autoStartDownloadForQuickDownload: boolean
  downloadThread: number
  userSetName: string
  userSetNameForNovel: string
  namingRuleList: string[]
  namingRuleListForNovel: string[]
  folderForMultiImageWorksSwitch: boolean
  folderForMultiImageWorksRule: string
  folderForMultiImageWorksImageNumber: number
  showOptions: boolean
  postDate: boolean
  postDateStart: number
  postDateEnd: number
  previewResult: boolean
  /** 搜索页预览每页显示的作品数量 */
  previewResultPageSize: number
  BMKNumSwitch: boolean
  BMKNumMin: number
  BMKNumMax: number
  BMKNumAverageSwitch: boolean
  BMKNumAverage: number
  setWHSwitch: boolean
  widthComparison: '>=' | '=' | '<='
  heightComparison: '>=' | '=' | '<='
  setWidthAndOr: '&' | '|'
  setWidth: number
  setHeight: number
  ratioSwitch: boolean
  ratio: 'square' | 'horizontal' | 'vertical' | 'userSet'
  userSetChecked: boolean
  userRatio: number
  userRatioLimit: '>=' | '=' | '<='
  idRangeSwitch: boolean
  idRangeComparisonForImageWorks: '>' | '<'
  idRangeComparisonForNovelWorks: '>' | '<'
  idRangeComparisonForNovelSeries: '>' | '<'
  idRangeComparisonForBookmarkImageWorks: '>' | '<'
  idRangeComparisonForBookmarkNovelWorks: '>' | '<'
  idRangeValueForImageWorks: number
  idRangeValueForNovelWorks: number
  idRangeValueForNovelSeries: number
  idRangeValueForBookmarkImageWorks: number
  idRangeValueForBookmarkNovelWorks: number
  filterBlackWhite: boolean
  sizeSwitch: boolean
  sizeMin: number
  sizeMax: number
  /** novelSaveAs 仅为保留兼容性而存在。新设置会从它里面继承用户以前保存的小说保存格式 */
  // 如果删掉它，那么当用户恢复或导入旧设置时，不会继承这个旧设置里保存的格式。
  // 顺序：它的顺序必须位于 novelSaveAsEPUB 和 novelSaveAsTXT 之前，
  // 这样才不会产生错误的覆盖。
  novelSaveAs: 'txt' | 'epub'
  novelSaveAsEPUB: boolean
  novelSaveAsTXT: boolean
  saveNovelMeta: boolean
  /**
   * EPUB 排版方向。horizontal 横排（默认），vertical 竖排（适合日语等 CJK 小说），
   * verticalForLangList 只对 epubVerticalLangList 里的语言使用竖排
   *（依据 EPUB 实际使用的语言标签判断）。
   *
   * ⚠️ 不能直接使用这个值的字面量，因为它可能是不确定的（verticalForLangList）。
   * 需要排版方向时必须用 `EPUBSetting.resolve()` 计算实际的方向。
   */
  epubWritingMode: 'horizontal' | 'vertical' | 'verticalForLangList'
  /**
   * epubWritingMode 为 verticalForLangList 时，对这些语言的小说使用竖排。
   * 每一项是一个语言标签，如 ja、zh-tw；只写主标签（如 zh）会匹配它的所有变体
   */
  epubVerticalLangList: string[]
  /**
   * EPUB 语言标签的来源，会写入 EPUB 的 dc:language 和 xml:lang。
   * novelLang 使用小说的语言；downloaderLang 使用下载器的界面语言；custom 使用用户自定义的语言代码
   */
  epubLangSource: 'novelLang' | 'downloaderLang' | 'custom'
  /** 用户自定义的 EPUB 语言标签，仅在 epubLangSource 为 custom 时生效 */
  epubCustomLang: string
  /**
   * 转换小说文本的用字。none 不转换（默认）；cn2tw 简体转繁体；tw2cn 繁体转简体。
   * 转换的范围是小说正文、元数据里的标题与简介、系列的设定资料；不转换文件名、标签列表。
   *
   * 转换需要加载对应的 opencc 字典文件，由 `ConvertNovelText` 模块按需加载。
   * 只对能判断出字形的中文生效，而且原文已经是目标用字时不会转换。
   */
  convertNovelText: 'none' | 'cn2tw' | 'tw2cn'
  deduplication: boolean
  dupliStrategy: 'strict' | 'loose'
  tagsSeparator: ',' | '#' | '^' | '&' | '_'
  fullNameLengthLimitSwitch: boolean
  fullNameLengthLimit: number
  /** 图片尺寸。original 原图, regular 普通, small 小图, thumb 方形缩略图 */
  imageSize: 'original' | 'regular' | 'small' | 'thumb'
  dateFormat: string
  userSetLang: 'zh-cn' | 'zh-tw' | 'ja' | 'en' | 'ko' | 'ru' | 'auto'
  bmkAfterDL: boolean
  /** 下载之后自动收藏时，图片数量超过这个值的多图作品不收藏 */
  bmkAfterDLImageLimit: number

  // 选项在表单中的值
  // origin 添加作品的原始标签，transl 添加翻译后的标签，none 不添加标签
  // 备注：这个设置项以前叫 widthTag（把 with 拼错了），旧数据的迁移见 ConvertOldSettings.renamedKeys
  withTag: 'origin' | 'transl' | 'none'
  // 根据表单中的值转换为实际使用的值：只要不是 none 就表示要添加标签
  withTagBoolean: boolean

  // 选项在表单中的值
  restrict: 'yes' | 'no'
  // 根据表单中的值转换为实际使用的值
  restrictBoolean: boolean

  /** 手动收藏 1 个作品时，是否显示收藏面板，让用户设置收藏参数 */
  showBookmarkPanel: boolean
  /** 收藏面板最多显示多少个“常用的标签”。取值范围是 0 - 100 */
  bookmarkPanelCommonTagsMax: number
  /** 收藏面板里“添加到”这个单选组的值。public 公开收藏，private 匿名收藏。
   *
   * 记住用户上一次的选择，这样下次打开面板时会使用它。默认值是 public */
  bookmarkPanelRestrict: 'public' | 'private'
  /** 收藏面板里“标签策略”这个单选组的值。
   *
   * origin 使用作品的原标签，transl 使用作品翻译后的标签，none 不使用标签，custom 使用用户输入的标签。
   * 默认值是 origin */
  bookmarkPanelTagMode: 'origin' | 'transl' | 'none' | 'custom'
  /** 收藏面板里“常用的标签”列表。它只在通过收藏面板发送收藏请求时更新，没有长度限制 */
  bookmarkPanelCommonTags: BookmarkPanelCommonTag[]

  userBlockList: boolean
  blockList: string[]
  quicklyBlockUsers: boolean
  removeBlockedUsersWork: boolean
  needTagMode: 'all' | 'one'
  theme: 'auto' | 'white' | 'dark'
  r18Folder: boolean
  r18FolderName: string
  blockTagsForSpecificUser: boolean
  blockTagsForSpecificUserShowList: boolean
  blockTagsForSpecificUserList: BlockTagsForSpecificUserItem[]
  magnifier: boolean
  magnifierSize: 'original' | 'regular'
  magnifierPosition: 'left' | 'right'
  bgDisplay: boolean
  bgOpacity: number
  bgPositionY: 'center' | 'top'
  createFolderByTag: boolean
  createFolderTagList: string[]
  createFolderTagList2: string[]
  createFolderByBookmarkTag: boolean
  createFolderBookmarkTagList: string[]
  createFolderBookmarkTagList2: string[]
  downloadUgoiraFirst: boolean
  downAllAges: boolean
  downR18: boolean
  downR18G: boolean
  switchTabBar: 'over' | 'click'
  zeroPadding: boolean
  zeroPaddingLength: number
  showFastSearchArea: boolean
  saveMetaType0: boolean
  saveMetaType1: boolean
  saveMetaType2: boolean
  saveMetaType3: boolean
  saveMetaFormatTXT: boolean
  saveMetaFormatJSON: boolean
  /** 元数据文件的保存位置。work 表示和作品文件放在同一个文件夹里；folder 表示保存到 saveMetaFolder 指定的文件夹里 */
  saveMetaFolderType: 'work' | 'folder'
  /** 保存到指定文件夹时使用的文件夹路径（相对于浏览器的下载目录） */
  saveMetaFolder: string
  /** 为每个页面类型设置不同的命名规则的开关 */
  setNameRuleForEachPageType: boolean
  /** 每个页面类型所使用的命名规则 */
  // 这里应该使用 Map 结构，但是 JSON.stringify 不能处理 Map 类型，所以简化成了 Object
  nameRuleForEachPageType: { [key in PageName]: string }
  nameRuleForEachPageTypeForNovel: { [key in PageName]: string }
  showNotificationAfterDownloadComplete: boolean
  boldKeywords: boolean
  autoExportResult: boolean
  autoExportResultCSV: boolean
  autoExportResultJSON: boolean
  autoExportResultNumber: number
  PreviewWork: boolean
  showDownloadBtnOnThumb: boolean
  prevWorkSize: 'original' | 'regular' | 'small'
  previewWorkWait: number
  /** 是否允许预览区域遮挡作品缩略图，这样预览图可以显示的更大 */
  allowPreviewCoverThumbnail: boolean
  showPreviewWorkTip: boolean
  showOriginImage: boolean
  showOriginImageSize: 'original' | 'regular'
  tipHowToUse: boolean
  whatIsNewFlag: string
  replaceSquareThumb: boolean
  noFolderSwitch: boolean
  noFolderWhenUgoira: boolean
  noFolderWhenDownload1Image: boolean
  noFolderWhenDownloadMultipleImages: boolean
  noFolderWhenNovel: boolean
  noSerialNo: boolean
  noSerialNoForSingleImg: boolean
  noSerialNoForMultiImg: boolean
  setNoSerialNoForUgoira: boolean
  setUserNameShow: boolean
  setUserNameList: {
    [uid: string]: string
  }
  setTagAliasShow: boolean
  setTagAliasList: {
    [alias: string]: string
  }
  useTagAliasForTagsNamingRule: boolean
  removeAtFromUsername: boolean
  showLargerThumbnails: boolean
  wheelScrollSwitchImageOnPreviewWork: boolean
  checkBlockTagsForPreviewWork: boolean
  /** 预览作品时，是否可以用键盘切换图片。备注：这个设置项以前叫 swicthImageByKeyboard（switch 拼错了） */
  switchImageByKeyboard: boolean
  /**不抓取多图作品的最后一张图片 */
  doNotCrawlLastImagesSwitch: boolean
  doNotCrawlLastImagesCount: number
  downloadNovelCoverImage: boolean
  downloadNovelEmbeddedImage: boolean
  novelEmbeddedImageSize: 'original' | '1200' | '480' | '240' | '128'
  previewSingleImageWork: boolean
  previewMultiImageWork: boolean
  previewUgoira: boolean
  tipPreviewWork: boolean
  tipHotkeysViewLargeImage: boolean
  /**定时抓取的间隔时间，注意单位是分钟而不是毫秒 */
  timedCrawlInterval: number
  slowCrawl: boolean
  slowCrawlOnWorksNumber: number
  downloadOnClickBookmark: boolean
  downloadOnClickLike: boolean
  exportLog: boolean
  exportLogTiming: 'crawlComplete' | 'downloadComplete'
  exportLogNormal: boolean
  exportLogError: boolean
  exportLogExclude: string[]
  DoNotDownloadLastFewImagesShow: boolean
  DoNotDownloadLastFewImagesList: {
    uid: number
    user: string
    value: number
  }[]
  UseDifferentNameRuleIfWorkHasTagSwitch: boolean
  UseDifferentNameRuleIfWorkHasTagShow: boolean
  UseDifferentNameRuleIfWorkHasTagList: {
    id: number
    tags: string[]
    rule: string
  }[]
  AIGenerated: boolean
  notAIGenerated: boolean
  UnknownAI: boolean
  setFileDownloadOrder: boolean
  downloadOrder: 'desc' | 'asc'
  downloadOrderSortBy: 'ID' | 'bookmarkCount' | 'bookmarkID'
  tipAltXToShowControlPanel: boolean
  tipAltSToSelectWork: boolean
  tipMarqueeToSelectWork: boolean
  tipBookmarkButton: boolean
  highlightFollowingUsers: boolean
  exportIDList: boolean
  displayThumbnailListOnMultiImageWorkPage: boolean
  tipBookmarkManage: boolean
  requestSponsorshipTime: number
  PreviewWorkDetailInfo: boolean
  PreviewDetailInfoWidth: number
  removeWorksOfFollowedUsersOnSearchPage: boolean
  saveWorkDescription: boolean
  saveDescriptionType0: boolean
  saveDescriptionType1: boolean
  saveDescriptionType2: boolean
  saveDescriptionType3: boolean
  saveEachDescription: boolean
  summarizeDescription: boolean
  /** 简介文件的保存位置。work 表示和作品文件放在同一个文件夹里；folder 表示保存到 saveDescriptionFolder 指定的文件夹里 */
  saveDescriptionFolderType: 'work' | 'folder'
  /** 保存到指定文件夹时使用的文件夹路径（相对于浏览器的下载目录） */
  saveDescriptionFolder: string
  /** 慢速抓取时，相邻两次请求之间等待的毫秒数。最小 1000。备注：以前叫 slowCrawlDealy（Delay 拼错了） */
  slowCrawlDelay: number
  /**设置下载一个文件后，需要等待多久才能开始下一次下载。值为 0 - 3600 秒，允许小数 */
  downloadInterval: number
  downloadIntervalOnWorksNumber: number
  tipOpenWikiLink: boolean
  copyWorkInfoFormat: string
  showCopyBtnOnThumb: boolean
  showLikeBtnOnThumb: boolean
  showBookmarkBtnOnThumb: boolean
  copyFormatImage: boolean
  copyFormatText: boolean
  copyFormatHtml: boolean
  tipCopyWorkInfoButton: boolean
  copyImageSize: 'original' | 'regular'
  crawlLatestFewWorks: boolean
  crawlLatestFewWorksNumber: number
  rememberTheLastSaveLocation: boolean
  autoMergeNovel: boolean
  /** 自动合并系列小说时，如果一篇小说属于某个系列，则不下载它（因为合并后的小说里会包含这篇小说，所以没必要重复下载） */
  skipNovelsInSeriesWhenAutoMerge: boolean
  seriesNovelNameRule: string
  filterSearchResults: boolean
  logVisibleDefault: 'show' | 'hide'
  tipPinOption: boolean
  tipCloseAskFileSaveLocation: boolean
  tipCloseAskFileSaveLocationOnce: boolean
  /** 只下载这些语言的小说 */
  novelLanguageSwitch: boolean
  /** 小说语言的白名单，例如 ja、zh-cn。只有语言在这个列表里的小说才会被抓取 */
  novelLanguageList: string[]
  titleIncludeSwitch: boolean
  titleIncludeList: string[]
  titleExcludeSwitch: boolean
  titleExcludeList: string[]
  alsoCheckSeriesTitle: boolean
  crawlOriginalWork: boolean
  crawlNonOriginalWork: boolean
  looseMatchOriginal: boolean
  /** 「来自用户」过滤器：保留已关注用户的作品 */
  crawlFollowedUsers: boolean
  /** 「来自用户」过滤器：保留未关注用户的作品 */
  crawlNonFollowedUsers: boolean
  tipImageViewer: boolean
  removeEmoji: boolean
  serialNoStart: 0 | 1
  DonotCrawlAlreadyDownloadedWorks: boolean
  showBorderOnDownloadedWorks: boolean
  borderColor: string
  borderWidth: number
  debugForWorkThumbnail: boolean
  onlyCrawlLastFewImagesSwitch: boolean
  onlyCrawlLastFewImagesCount: number
  doNotCrawlFirstImagesSwitch: boolean
  doNotCrawlFirstImagesCount: number
  pinnedOptionsV2: number[]
  debugForWiki: boolean
  singleEPUBFileSizeLimit: number
  imageToGray: boolean
  expandedCards: ExpandedCards
  clickOptionCardToToggleSwitch: boolean
  clickSettingNameOpenWiki: boolean
  downloadIntervalSwitch: boolean
  /** 在合并系列小说时，只要有一篇小说符合过滤条件，就保存该系列里的所有小说 */
  saveAllSeriesNovelsIfOneMatches: boolean
  settingsAcrossDifferentTabs: 'synchronizeChanges' | 'doNotSynchronizeChanges'
  autoExportSettings: boolean
  autoExportSettingsStrategy: 'timed' | 'onSettingChange'
  autoExportSettingsInterval: number
  tipManuallyExcludeWorks: boolean
  tipAltEToExcludeWork: boolean
  tipMarqueeToExcludeWork: boolean
  /** 用户自定义的一级快捷键。键为命令名，值为按键组合；未设置的命令不会出现在对象里 */
  hotkeys: HotkeyMap
  tipHowToCrawlUserWorks: boolean
  tipButtonsOnThumbnail: boolean
}

type SettingKeys = keyof XzSetting

class Settings {
  constructor() {
    this.restore()
    this.bindEvents()
  }

  // 默认设置
  private readonly defaultSettings: XzSetting = {
    crawlNumber: {
      [PageName.Unsupported]: {
        work: false,
        page: false,
        min: 0,
        max: 0,
        value: 0,
        tip: '-1',
      },
      [PageName.Home]: {
        work: false,
        page: false,
        min: 0,
        max: 0,
        value: 0,
        tip: '1',
      },
      [PageName.Artwork]: {
        work: true,
        page: false,
        min: 1,
        max: -1,
        value: -1,
        tip: '_负1或者大于0',
      },
      [PageName.UserHome]: {
        work: false,
        page: true,
        min: 1,
        max: -1,
        value: -1,
        tip: '_负1或者大于0',
      },
      [PageName.BookmarkLegacy]: {
        work: false,
        page: true,
        min: 1,
        max: -1,
        value: -1,
        tip: '_负1或者大于0',
      },
      [PageName.Bookmark]: {
        work: false,
        page: true,
        min: 1,
        max: -1,
        value: -1,
        tip: '_负1或者大于0',
      },
      [PageName.ArtworkSearch]: {
        work: false,
        page: true,
        min: 1,
        max: 5000,
        value: 1,
        tip: '1 - 5000',
      },
      [PageName.AreaRanking]: {
        work: true,
        page: false,
        min: 1,
        max: 50,
        value: 50,
        tip: '',
      },
      [PageName.ArtworkRanking]: {
        work: true,
        page: false,
        min: 1,
        max: 500,
        value: 100,
        tip: '1 - 500',
      },
      [PageName.Pixivision]: {
        work: false,
        page: false,
        min: 0,
        max: 0,
        value: 0,
        tip: '',
      },
      [PageName.BookmarkDetail]: {
        work: true,
        page: false,
        min: 1,
        max: 1000,
        value: 100,
        tip: '1 - 1000',
      },
      [PageName.NewArtworkFromFollowing]: {
        work: false,
        page: true,
        min: 1,
        max: 100,
        value: 100,
        tip: '1 - 100',
      },
      [PageName.Discover]: {
        work: false,
        page: false,
        min: 0,
        max: 0,
        value: 0,
        tip: '',
      },
      [PageName.NewArtworkFromAllUsers]: {
        work: true,
        page: false,
        min: 1,
        max: 1000,
        value: 100,
        tip: '1 - 1000',
      },
      [PageName.Novel]: {
        work: true,
        page: false,
        min: 1,
        max: -1,
        value: -1,
        tip: '_负1或者大于0',
      },
      [PageName.NovelSeries]: {
        work: false,
        page: false,
        min: 0,
        max: 0,
        value: 0,
        tip: '',
      },
      [PageName.NovelSearch]: {
        work: false,
        page: true,
        min: 1,
        max: 5000,
        value: 1,
        tip: '1 - 5000',
      },
      [PageName.NovelRanking]: {
        work: true,
        page: false,
        min: 1,
        max: 100,
        value: 100,
        tip: '1 - 100',
      },
      [PageName.NewNovelFromFollowing]: {
        work: false,
        page: true,
        min: 1,
        max: 100,
        value: 100,
        tip: '1 - 100',
      },
      [PageName.NewNovelFromAllUsers]: {
        work: true,
        page: false,
        min: 1,
        max: 1000,
        value: 100,
        tip: '1 - 1000',
      },
      [PageName.ArtworkSeries]: {
        work: false,
        page: true,
        min: 1,
        max: 1000,
        value: 1000,
        tip: '1 - 1000',
      },
      [PageName.Following]: {
        work: false,
        page: true,
        min: 1,
        max: -1,
        value: 1,
        tip: '_负1或者大于0',
      },
      [PageName.Request]: {
        work: false,
        page: false,
        min: 0,
        max: 0,
        value: 0,
        tip: '',
      },
      [PageName.Unlisted]: {
        work: false,
        page: false,
        min: 0,
        max: 0,
        value: 0,
        tip: '',
      },
      [PageName.DiscoverUsers]: {
        work: false,
        page: false,
        min: 0,
        max: 0,
        value: 0,
        tip: '',
      },
      [PageName.Dashboard]: {
        work: false,
        page: false,
        min: 0,
        max: 0,
        value: 0,
        tip: '',
      },
      [PageName.Contest]: {
        work: false,
        page: true,
        min: 1,
        max: -1,
        value: -1,
        tip: '_负1或者大于0',
      },
      [PageName.SearchUsers]: {
        work: false,
        page: false,
        min: 0,
        max: 0,
        value: 0,
        tip: '',
      },
      [PageName.UserRequest]: {
        work: true,
        page: false,
        min: 1,
        max: -1,
        value: -1,
        tip: '_负1或者大于0',
      },
      [PageName.NovelGenre]: {
        work: false,
        page: false,
        min: 0,
        max: 0,
        value: 0,
        tip: '',
      },
      [PageName.NovelMarkerAll]: {
        work: false,
        page: true,
        min: 1,
        max: -1,
        value: -1,
        tip: '_负1或者大于0',
      },
      [PageName.WatchListNovel]: {
        work: false,
        page: true,
        min: 1,
        max: -1,
        value: -1,
        tip: '_负1或者大于0',
      },
      [PageName.WatchListManga]: {
        work: false,
        page: true,
        min: 1,
        max: -1,
        value: -1,
        tip: '_负1或者大于0',
      },
    },
    onlyCrawlFirstFewImagesSwitch: false,
    onlyCrawlFirstFewImagesCount: 1,
    multiImageWorkImageLimitSwitch: false,
    multiImageWorkImageLimit: 10,
    downType0: true,
    downType1: true,
    downType2: true,
    downType3: true,
    downAllAges: true,
    downR18: true,
    downR18G: true,
    downSingleImg: true,
    downMultiImg: true,
    downColorImg: true,
    downBlackWhiteImg: true,
    downJPGImg: true,
    downPNGImg: true,
    coloredRatio: 25,
    downNotBookmarked: true,
    downBookmarked: true,
    ugoiraSaveAs: 'webp',
    ugoiraSaveAsWebM: false,
    ugoiraSaveAsWebP: true,
    ugoiraSaveAsGIF: false,
    ugoiraSaveAsAPNG: false,
    ugoiraSaveAsZIP: false,
    ugoiraSaveAsUgoira: false,
    animatedWebPQuality: 'lossy',
    saveThumbnailForUgoira: false,
    convertUgoiraThread: 1,
    needTag: [],
    notNeedTagWholeSwitch: true,
    notNeedTagWhole: [],
    notNeedTagPartialSwitch: true,
    notNeedTagPartial: [],
    autoStartDownload: true,
    autoStartDownloadForQuickDownload: true,
    downloadThread: 3,
    userSetName: Config.defaultNameRuleForArtwork,
    userSetNameForNovel: Config.defaultNameRuleForNovel,
    namingRuleList: [Config.defaultNameRuleForArtwork],
    namingRuleListForNovel: [Config.defaultNameRuleForNovel],
    folderForMultiImageWorksSwitch: false,
    folderForMultiImageWorksRule: '{pid}',
    folderForMultiImageWorksImageNumber: 1,
    showOptions: true,
    postDate: false,
    // 2009 年 1 月 1 日
    postDateStart: 1230739200000,
    // 2100 年 1 月 1 日
    postDateEnd: 4102416000000,
    previewResult: true,
    previewResultPageSize: 200,
    BMKNumSwitch: false,
    BMKNumMin: 0,
    BMKNumMax: Config.BookmarkCountLimit,
    BMKNumAverageSwitch: false,
    BMKNumAverage: 600,
    setWHSwitch: false,
    widthComparison: '>=',
    heightComparison: '>=',
    setWidthAndOr: '&',
    setWidth: 0,
    setHeight: 0,
    ratioSwitch: false,
    ratio: 'horizontal',
    userSetChecked: false,
    userRatio: 1.4,
    userRatioLimit: '>=',
    idRangeSwitch: false,
    idRangeComparisonForImageWorks: '>',
    idRangeComparisonForNovelWorks: '>',
    idRangeComparisonForNovelSeries: '>',
    idRangeComparisonForBookmarkImageWorks: '>',
    idRangeComparisonForBookmarkNovelWorks: '>',
    idRangeValueForImageWorks: 0,
    idRangeValueForNovelWorks: 0,
    idRangeValueForNovelSeries: 0,
    idRangeValueForBookmarkImageWorks: 0,
    idRangeValueForBookmarkNovelWorks: 0,
    needTagSwitch: false,
    notNeedTagSwitch: false,
    filterBlackWhite: false,
    sizeSwitch: false,
    sizeMin: 0,
    sizeMax: 100,
    novelSaveAs: 'epub',
    novelSaveAsEPUB: true,
    novelSaveAsTXT: false,
    saveNovelMeta: true,
    epubWritingMode: 'horizontal',
    epubVerticalLangList: ['ja', 'zh-tw'],
    epubLangSource: 'novelLang',
    epubCustomLang: 'ja',
    convertNovelText: 'none',
    deduplication: false,
    dupliStrategy: 'loose',
    tagsSeparator: ',',
    fullNameLengthLimitSwitch: true,
    /** 完整文件名（包含文件夹、文件名、扩展名）的长度限制 */
    fullNameLengthLimit: 210,
    imageSize: 'original',
    dateFormat: 'YYYY-MM-DD',
    userSetLang: 'auto',
    bmkAfterDL: false,
    bmkAfterDLImageLimit: 999,
    withTag: 'origin',
    restrict: 'no',
    withTagBoolean: true,
    restrictBoolean: false,
    showBookmarkPanel: false,
    bookmarkPanelCommonTagsMax: 30,
    bookmarkPanelRestrict: 'public',
    bookmarkPanelTagMode: 'origin',
    bookmarkPanelCommonTags: [],
    userBlockList: false,
    removeBlockedUsersWork: true,
    quicklyBlockUsers: true,
    blockList: [],
    theme: 'auto',
    needTagMode: 'all',
    r18Folder: false,
    r18FolderName: '[R-18&R-18G]',
    blockTagsForSpecificUser: false,
    blockTagsForSpecificUserShowList: true,
    blockTagsForSpecificUserList: [],
    magnifier: true,
    magnifierSize: 'original',
    magnifierPosition: 'right',
    bgDisplay: false,
    bgOpacity: 75,
    bgPositionY: 'top',
    createFolderByTag: false,
    createFolderTagList: [],
    createFolderTagList2: [],
    createFolderByBookmarkTag: false,
    createFolderBookmarkTagList: [],
    createFolderBookmarkTagList2: [],
    downloadUgoiraFirst: false,
    switchTabBar: 'over',
    zeroPadding: false,
    zeroPaddingLength: 3,
    showFastSearchArea: true,
    saveMetaType0: false,
    saveMetaType1: false,
    saveMetaType2: false,
    saveMetaType3: false,
    saveMetaFormatTXT: true,
    saveMetaFormatJSON: false,
    saveMetaFolderType: 'work',
    saveMetaFolder: 'pixiv/metadata',
    setNameRuleForEachPageType: false,
    nameRuleForEachPageType: {
      [PageName.Unsupported]: Config.defaultNameRuleForArtwork,
      [PageName.Home]: Config.defaultNameRuleForArtwork,
      [PageName.Artwork]: Config.defaultNameRuleForArtwork,
      [PageName.UserHome]: Config.defaultNameRuleForArtwork,
      [PageName.BookmarkLegacy]:
        'pixiv/{page_tag}/{user}-{user_id}/{id}-{title}',
      [PageName.Bookmark]: 'pixiv/{page_tag}/{user}-{user_id}/{id}-{title}',
      [PageName.ArtworkSearch]:
        'pixiv/{page_tag}/{user}-{user_id}/{id}-{title}',
      [PageName.AreaRanking]: Config.defaultNameRuleForArtwork,
      [PageName.ArtworkRanking]: 'pixiv/{page_title}/{rank}-{id}-{title}',
      [PageName.Pixivision]: 'pixivision/{page_title}/{id}',
      [PageName.BookmarkDetail]: Config.defaultNameRuleForArtwork,
      [PageName.NewArtworkFromFollowing]: Config.defaultNameRuleForArtwork,
      [PageName.Discover]: Config.defaultNameRuleForArtwork,
      [PageName.NewArtworkFromAllUsers]: Config.defaultNameRuleForArtwork,
      [PageName.Novel]: Config.defaultNameRuleForArtwork,
      [PageName.NovelSeries]:
        'pixiv/{user}-{user_id}/{series_title}/{series_order}-{title}-{id}',
      [PageName.NovelSearch]: 'pixiv/{page_tag}/{user}-{user_id}/{id}-{title}',
      [PageName.NovelRanking]: 'pixiv/{page_title}/{rank}-{id}-{title}',
      [PageName.NewNovelFromFollowing]: Config.defaultNameRuleForArtwork,
      [PageName.NewNovelFromAllUsers]: Config.defaultNameRuleForArtwork,
      [PageName.ArtworkSeries]:
        'pixiv/{user}-{user_id}/{series_title}/{series_order}-{title}-{id}',
      [PageName.Following]: Config.defaultNameRuleForArtwork,
      [PageName.Request]: Config.defaultNameRuleForArtwork,
      [PageName.Unlisted]: Config.defaultNameRuleForArtwork,
      [PageName.DiscoverUsers]: Config.defaultNameRuleForArtwork,
      [PageName.Dashboard]: Config.defaultNameRuleForArtwork,
      [PageName.Contest]: 'pixiv/{page_title}/{user}-{user_id}/{id}-{title}',
      [PageName.SearchUsers]: Config.defaultNameRuleForArtwork,
      [PageName.UserRequest]: Config.defaultNameRuleForArtwork,
      [PageName.NovelGenre]: Config.defaultNameRuleForArtwork,
      [PageName.NovelMarkerAll]: Config.defaultNameRuleForArtwork,
      [PageName.WatchListManga]: Config.defaultNameRuleForArtwork,
      [PageName.WatchListNovel]: Config.defaultNameRuleForArtwork,
    },
    nameRuleForEachPageTypeForNovel: {
      [PageName.Unsupported]: Config.defaultNameRuleForNovel,
      [PageName.Home]: Config.defaultNameRuleForNovel,
      [PageName.Artwork]: Config.defaultNameRuleForNovel,
      [PageName.UserHome]: Config.defaultNameRuleForNovel,
      [PageName.BookmarkLegacy]: Config.defaultNameRuleForNovel,
      [PageName.Bookmark]: Config.defaultNameRuleForNovel,
      [PageName.ArtworkSearch]: Config.defaultNameRuleForNovel,
      [PageName.AreaRanking]: Config.defaultNameRuleForNovel,
      [PageName.ArtworkRanking]: Config.defaultNameRuleForNovel,
      [PageName.Pixivision]: Config.defaultNameRuleForNovel,
      [PageName.BookmarkDetail]: Config.defaultNameRuleForNovel,
      [PageName.NewArtworkFromFollowing]: Config.defaultNameRuleForNovel,
      [PageName.Discover]: Config.defaultNameRuleForNovel,
      [PageName.NewArtworkFromAllUsers]: Config.defaultNameRuleForNovel,
      [PageName.Novel]: Config.defaultNameRuleForNovel,
      [PageName.NovelSeries]: Config.defaultNameRuleForNovel,
      [PageName.NovelSearch]: Config.defaultNameRuleForNovel,
      [PageName.NovelRanking]: Config.defaultNameRuleForNovel,
      [PageName.NewNovelFromFollowing]: Config.defaultNameRuleForNovel,
      [PageName.NewNovelFromAllUsers]: Config.defaultNameRuleForNovel,
      [PageName.ArtworkSeries]: Config.defaultNameRuleForNovel,
      [PageName.Following]: Config.defaultNameRuleForNovel,
      [PageName.Request]: Config.defaultNameRuleForNovel,
      [PageName.Unlisted]: Config.defaultNameRuleForNovel,
      [PageName.DiscoverUsers]: Config.defaultNameRuleForNovel,
      [PageName.Dashboard]: Config.defaultNameRuleForNovel,
      [PageName.Contest]: Config.defaultNameRuleForNovel,
      [PageName.SearchUsers]: Config.defaultNameRuleForNovel,
      [PageName.UserRequest]: Config.defaultNameRuleForNovel,
      [PageName.NovelGenre]: Config.defaultNameRuleForNovel,
      [PageName.NovelMarkerAll]: Config.defaultNameRuleForNovel,
      [PageName.WatchListNovel]: Config.defaultNameRuleForNovel,
      [PageName.WatchListManga]: Config.defaultNameRuleForNovel,
    },
    showNotificationAfterDownloadComplete: false,
    boldKeywords: true,
    autoExportResult: false,
    autoExportResultCSV: false,
    autoExportResultJSON: true,
    autoExportResultNumber: 1,
    PreviewWork: true,
    showDownloadBtnOnThumb: true,
    prevWorkSize: 'regular',
    allowPreviewCoverThumbnail: false,
    previewWorkWait: 400,
    showPreviewWorkTip: true,
    showOriginImage: true,
    showOriginImageSize: 'original',
    tipHowToUse: true,
    whatIsNewFlag: Config.whatIsNewFlagDefault,
    replaceSquareThumb: true,
    noFolderSwitch: false,
    noFolderWhenUgoira: true,
    noFolderWhenDownload1Image: true,
    noFolderWhenDownloadMultipleImages: false,
    noFolderWhenNovel: false,
    noSerialNo: true,
    noSerialNoForSingleImg: false,
    noSerialNoForMultiImg: false,
    setNoSerialNoForUgoira: true,
    setUserNameShow: true,
    setUserNameList: {},
    setTagAliasShow: true,
    setTagAliasList: {},
    useTagAliasForTagsNamingRule: false,
    removeAtFromUsername: false,
    showLargerThumbnails: false,
    wheelScrollSwitchImageOnPreviewWork: true,
    checkBlockTagsForPreviewWork: false,
    switchImageByKeyboard: true,
    doNotCrawlLastImagesSwitch: false,
    doNotCrawlLastImagesCount: 1,
    downloadNovelCoverImage: true,
    downloadNovelEmbeddedImage: true,
    novelEmbeddedImageSize: 'original',
    previewSingleImageWork: true,
    previewMultiImageWork: true,
    previewUgoira: true,
    tipPreviewWork: true,
    tipHotkeysViewLargeImage: true,
    timedCrawlInterval: 30,
    slowCrawl: true,
    slowCrawlOnWorksNumber: 100,
    downloadOnClickBookmark: false,
    downloadOnClickLike: false,
    exportLog: false,
    exportLogTiming: 'downloadComplete',
    exportLogNormal: false,
    exportLogError: true,
    exportLogExclude: ['404', '429', '500'],
    DoNotDownloadLastFewImagesShow: false,
    DoNotDownloadLastFewImagesList: [],
    UseDifferentNameRuleIfWorkHasTagSwitch: false,
    UseDifferentNameRuleIfWorkHasTagShow: true,
    UseDifferentNameRuleIfWorkHasTagList: [],
    AIGenerated: true,
    notAIGenerated: true,
    UnknownAI: true,
    setFileDownloadOrder: false,
    downloadOrder: 'desc',
    downloadOrderSortBy: 'ID',
    tipAltXToShowControlPanel: true,
    tipAltSToSelectWork: true,
    tipMarqueeToSelectWork: true,
    tipBookmarkButton: true,
    highlightFollowingUsers: true,
    exportIDList: false,
    displayThumbnailListOnMultiImageWorkPage: true,
    tipBookmarkManage: true,
    requestSponsorshipTime: 0,
    PreviewWorkDetailInfo: false,
    PreviewDetailInfoWidth: 400,
    removeWorksOfFollowedUsersOnSearchPage: false,
    saveWorkDescription: false,
    saveDescriptionType0: true,
    saveDescriptionType1: true,
    saveDescriptionType2: true,
    saveDescriptionType3: false,
    saveEachDescription: true,
    summarizeDescription: false,
    saveDescriptionFolderType: 'work',
    saveDescriptionFolder: 'pixiv/description',
    slowCrawlDelay: 1800,
    downloadInterval: 1,
    downloadIntervalOnWorksNumber: 150,
    tipOpenWikiLink: true,
    // 这个设置项的输入框是 textarea，里面的换行就是真正的换行符。
    // 以前用 {n} 表示换行，它会在 ConvertOldSettings.convertString 里被转换成换行符
    copyWorkInfoFormat: `id: {id}
title: {title}
tags: {tags}
user: {user}
url: {url}`,
    showCopyBtnOnThumb: true,
    showLikeBtnOnThumb: false,
    showBookmarkBtnOnThumb: false,
    copyFormatImage: false,
    copyFormatText: true,
    copyFormatHtml: true,
    tipCopyWorkInfoButton: true,
    copyImageSize: 'original',
    crawlLatestFewWorks: false,
    crawlLatestFewWorksNumber: 10,
    rememberTheLastSaveLocation: false,
    autoMergeNovel: false,
    skipNovelsInSeriesWhenAutoMerge: true,
    seriesNovelNameRule:
      'novel series/{page_tag}/{series_title}-{series_id}-{user}-{part}-{tags}.{ext}',
    filterSearchResults: false,
    logVisibleDefault: 'show',
    tipCloseAskFileSaveLocation: true,
    tipPinOption: true,
    tipCloseAskFileSaveLocationOnce: true,
    novelLanguageSwitch: false,
    novelLanguageList: [],
    titleIncludeSwitch: false,
    titleIncludeList: [],
    titleExcludeSwitch: false,
    titleExcludeList: [],
    alsoCheckSeriesTitle: false,
    crawlOriginalWork: true,
    crawlNonOriginalWork: true,
    looseMatchOriginal: true,
    crawlFollowedUsers: true,
    crawlNonFollowedUsers: true,
    tipImageViewer: true,
    removeEmoji: false,
    serialNoStart: 0,
    DonotCrawlAlreadyDownloadedWorks: false,
    showBorderOnDownloadedWorks: false,
    borderColor: '#ff4060',
    borderWidth: 3,
    debugForWorkThumbnail: false,
    onlyCrawlLastFewImagesSwitch: false,
    onlyCrawlLastFewImagesCount: 1,
    doNotCrawlFirstImagesSwitch: false,
    doNotCrawlFirstImagesCount: 1,
    pinnedOptionsV2: [0, 1],
    debugForWiki: false,
    singleEPUBFileSizeLimit: 200,
    imageToGray: false,
    clickOptionCardToToggleSwitch: false,
    /** 保存每个可折叠区域的展开/折叠状态 */
    // home 里的二级分类名称是直接在这里指定的。其他导航分类里的二级分类名称来自 OptionConfigs.ts 里的 categorySchema 对象里，对应的一级分类的 level2.id。
    // 每个一级分类里的首个二级分类是默认展开的，这样用户至少可以看到第一个二级分类的内容，不需要手动点击来展开它。
    expandedCards: {
      home: {
        /** 置顶的设置区域 */
        pinnedOptions: true,
        /** “开始抓取”区域 */
        crawlBtns: true,
        /** “附加功能”区域 */
        otherBtns: false,
        /** 下载区域 */
        downloadArea: false,
      },
      filter: {
        scope: true,
        workType: false,
        workData: false,
        tagAndTitle: false,
        multiImage: false,
        blockUsers: false,
        strategy: false,
      },
      naming: {
        names: true,
        adjustFolders: false,
        serial: false,
        alias: false,
        removeSpecialChars: false,
      },
      download: {
        behavior: true,
        record: false,
        imageSize: false,
        ugoira: false,
        novel: false,
        metadata: false,
      },
      enhance: {
        preview: true,
        thumbnail: false,
        thumbnailButtons: false,
        bookmark: false,
        other: false,
        searchPage: false,
      },
      general: {
        language: true,
        appearance: false,
        operation: false,
        log: false,
        manageSettings: false,
      },
    },
    clickSettingNameOpenWiki: true,
    downloadIntervalSwitch: true,
    saveAllSeriesNovelsIfOneMatches: false,
    settingsAcrossDifferentTabs: 'synchronizeChanges',
    autoExportSettings: false,
    autoExportSettingsStrategy: 'timed',
    autoExportSettingsInterval: 24,
    tipManuallyExcludeWorks: true,
    tipButtonsOnThumbnail: true,
    tipAltEToExcludeWork: true,
    tipMarqueeToExcludeWork: true,
    hotkeys: defaultHotkeys,
    tipHowToCrawlUserWorks: true,
  }

  private allSettingKeys = Object.keys(this.defaultSettings)

  // 值为浮点数的设置
  private floatNumberKey = [
    'userRatio',
    'sizeMin',
    'sizeMax',
    'downloadInterval',
  ]

  // 值为整数的设置不必单独列出

  // 值为 number[] 的设置
  private numberArrayKeys = ['pinnedOptionsV2']

  // 值为字符串数组的设置
  private stringArrayKeys = [
    'namingRuleList',
    'namingRuleListForNovel',
    'blockList',
    'needTag',
    'notNeedTagWhole',
    'notNeedTagPartial',
    'createFolderTagList',
    'createFolderTagList2',
    'createFolderBookmarkTagList',
    'createFolderBookmarkTagList2',
    'exportLogExclude',
    'novelLanguageList',
    'titleIncludeList',
    'titleExcludeList',
    'epubVerticalLangList',
  ]

  // 以默认设置作为初始设置
  public settings: XzSetting = Utils.deepCopy(this.defaultSettings)

  /** 正在应用其他标签页的设置，避免产生回写循环 */
  private isApplyingSettingsFromOtherTab = false

  /** 当前标签页的设置是否已从本地存储恢复 */
  private settingsRestored = false

  /** 设置恢复期间收到的最新设置快照 */
  private pendingSettingsFromOtherTab?: Partial<XzSetting>

  /** 当前待保存的设置是否需要在成功保存后通知 */
  private shouldFireSettingsStored = false

  private bindEvents() {
    // 当设置发生变化时进行本地存储
    window.addEventListener(EVT.list.settingChange, () => {
      if (!this.isApplyingSettingsFromOtherTab) {
        this.shouldFireSettingsStored ||= this.settingsRestored
        this.store()
      }
    })

    browser.storage.onChanged.addListener((changes, areaName) => {
      this.receiveSettingsFromOtherTab(changes, areaName)
    })

    window.addEventListener(EVT.list.resetSettings, () => {
      const result = window.confirm(lang.transl('_是否重置设置'))
      if (result) {
        this.reset()
      }
    })

    window.addEventListener(EVT.list.resetFollowingData, () => {
      const result = window.confirm(
        lang.transl('_是否清除下载器保存的关注数据')
      )
      if (result) {
        browser.runtime.sendMessage({
          msg: 'resetFollowingData',
        })
        toast.success(lang.transl('_已清除'))
      }
    })

    window.addEventListener(EVT.list.exportSettings, () => {
      this.exportSettings()
    })

    window.addEventListener(EVT.list.importSettings, () => {
      this.importSettings()
    })

    window.addEventListener(EVT.list.resetHelpTip, () => {
      this.resetHelpTip()
    })

    // 切换只选择动图/选择全部作品类型
    const codes = ['onlyugoira', 'qw222']
    for (const code of codes) {
      secretSignal.register(code, () => {
        // 如果只有动图被选中，则改为选择全部作品类型
        if (
          this.settings.downType2 &&
          !this.settings.downType0 &&
          !this.settings.downType1 &&
          !this.settings.downType3
        ) {
          this.setSetting('downType0', true)
          this.setSetting('downType1', true)
          this.setSetting('downType3', true)
          toast.warning('onlyUgoira off')
        } else {
          // 对于其他情况，不管动图有没有被选中，都改为只选择动图
          if (this.settings.downType0) {
            this.setSetting('downType0', false)
          }
          if (this.settings.downType1) {
            this.setSetting('downType1', false)
          }
          this.setSetting('downType2', true)
          if (this.settings.downType3) {
            this.setSetting('downType3', false)
          }
          toast.success('onlyUgoira on')
        }
      })
    }

    ppdTask.register(12, 'Export browser.storage.local data', () => {
      browser.storage.local.get().then((result) => {
        if (result) {
          const blob = Utils.json2Blob(result)
          const url = URL.createObjectURL(blob)
          Utils.downloadFile(
            url,
            Config.appName + ` browser.storage.local.json`
          )
        }
      })
    })
  }

  // 读取恢复设置
  private restore() {
    let restoreData = Utils.deepCopy(this.defaultSettings)
    // 首先从 browser.storage 获取配置
    browser.storage.local.get(Config.settingStoreName).then((result) => {
      if (result[Config.settingStoreName]) {
        restoreData = result[Config.settingStoreName] as XzSetting
      }

      // 有些设置项的 key 是 PageName（页面类型）。
      // 当我添加了新的页面类型之后，下面的代码会把新的页面类型及其配置添加到旧的设置项里。
      const keys = [
        'crawlNumber',
        'nameRuleForEachPageType',
        'nameRuleForEachPageTypeForNovel',
      ] as const
      for (const key of keys) {
        if (!restoreData[key]) {
          continue
        }

        for (const [pageTypeNo, cfg] of Object.entries(
          this.defaultSettings[key]
        ) as unknown as PageEntry[]) {
          if (restoreData[key][pageTypeNo] === undefined) {
            restoreData[key][pageTypeNo] = cfg
          }
        }
      }

      // 以前 OptionCategoryLevel1 里的第一个 id 是 crawl，后来我改成了 filter。
      // 所以需要迁移旧版本的 expandedCards 配置，
      // 如果 filter 不存在的话，就添加它（重要，否则旧设置里永远不会添加 filter 分类），
      // 并让它继承 crawl 的值。
      const oldExpandedCards1 = (restoreData.expandedCards as any)?.crawl
      if (!restoreData.expandedCards?.filter && oldExpandedCards1) {
        restoreData.expandedCards.filter = oldExpandedCards1
      }

      this.assignSettings(restoreData)
      this.settingsRestored = true
      if (this.pendingSettingsFromOtherTab) {
        this.applySettingsFromOtherTab(this.pendingSettingsFromOtherTab)
        this.pendingSettingsFromOtherTab = undefined
      }
      EVT.fire('settingInitialized')
    })
  }

  private store = Utils.debounce(() => {
    const fireSettingsStoredEvent = this.shouldFireSettingsStored
    this.shouldFireSettingsStored = false

    // browser.storage.local 的储存上限是 5 MiB（5242880 Byte）
    browser.storage.local
      .set({
        [Config.settingStoreName]: this.settings,
      })
      .then(() => {
        if (fireSettingsStoredEvent) {
          EVT.fire('settingsStored')
        }
      })
  }, 50)

  /** 接收整个设置对象，通过循环将其更新到 settings 对象上 */
  // 循环设置而不是整个替换的原因：
  // 1. 进行类型转换，如某些设置项是 number，但旧设置里是 string，setSetting 可以把它们转换到正确的类型
  // 2. 某些选项在旧版本里没有，所以不能用旧的设置覆盖新的设置
  private assignSettings(data: XzSetting) {
    const origin = Utils.deepCopy(data)
    // 迁移旧版本的设置数据。例如旧的 notNeedTag 要按照 tagMatchMode 分配给对应的新输入框
    convertOldSettings.convertExcludeTag(origin)
    for (const [key, value] of Object.entries(origin)) {
      this.setSetting(key as SettingKeys, value)
    }
  }

  /** 接收并应用其他标签页保存的设置 */
  private receiveSettingsFromOtherTab(
    changes: { [key: string]: browser.Storage.StorageChange },
    areaName: string
  ) {
    if (areaName !== 'local') {
      return
    }

    const change = changes[Config.settingStoreName]
    const data = change?.newValue
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return
    }

    const remoteSettings = data as Partial<XzSetting>
    if (!this.settingsRestored) {
      this.pendingSettingsFromOtherTab = remoteSettings
      return
    }

    this.applySettingsFromOtherTab(remoteSettings)
  }

  /** 按同步方式应用其他标签页的设置 */
  private applySettingsFromOtherTab(remoteSettings: Partial<XzSetting>) {
    const remoteSyncMode =
      remoteSettings.settingsAcrossDifferentTabs ??
      this.defaultSettings.settingsAcrossDifferentTabs
    const syncModeChanged =
      remoteSyncMode !== this.settings.settingsAcrossDifferentTabs

    // 同步方式（即 settingsAcrossDifferentTabs 设置的值）总是会同步变化，以便可以从“保持不变”恢复到同步状态
    if (!syncModeChanged && remoteSyncMode === 'doNotSynchronizeChanges') {
      return
    }

    this.isApplyingSettingsFromOtherTab = true
    try {
      if (syncModeChanged) {
        this.setSetting('settingsAcrossDifferentTabs', remoteSyncMode)
      }

      for (const [key, value] of Object.entries(remoteSettings)) {
        const settingKey = convertOldSettings.convertKey(key) as SettingKeys
        if (
          settingKey === 'settingsAcrossDifferentTabs' ||
          !this.allSettingKeys.includes(settingKey) ||
          this.isSameSettingValue(this.settings[settingKey], value)
        ) {
          continue
        }
        this.setSetting(settingKey, value)
      }
    } finally {
      this.isApplyingSettingsFromOtherTab = false
    }
  }

  /** 比较设置值是否相同 */
  private isSameSettingValue(value1: unknown, value2: unknown): boolean {
    if (Object.is(value1, value2)) {
      return true
    }

    if (
      value1 === null ||
      value2 === null ||
      typeof value1 !== 'object' ||
      typeof value2 !== 'object'
    ) {
      return false
    }

    if (Array.isArray(value1) || Array.isArray(value2)) {
      if (!Array.isArray(value1) || !Array.isArray(value2)) {
        return false
      }
      if (value1.length !== value2.length) {
        return false
      }
      return value1.every((value, index) =>
        this.isSameSettingValue(value, value2[index])
      )
    }

    const object1 = value1 as Record<string, unknown>
    const object2 = value2 as Record<string, unknown>
    const keys1 = Object.keys(object1)
    const keys2 = Object.keys(object2)
    if (keys1.length !== keys2.length) {
      return false
    }

    return keys1.every(
      (key) =>
        Object.hasOwn(object2, key) &&
        this.isSameSettingValue(object1[key], object2[key])
    )
  }

  /** 导出当前设置 */
  public async exportSettings() {
    const blob = Utils.json2Blob(this.settings)
    const filename = `PPD Settings/${Config.appName} Settings-${Tools.formatDateTimeInFilename()}.json`
    await SendDownload.noReply(blob, filename, 'downloadsAPI')
    toast.success(lang.transl('_已导出设置'))
  }

  private async importSettings() {
    const loadedJSON = (await Utils.loadJSONFile().catch((err) => {
      return msgBox.error(err)
    })) as XzSetting
    if (!loadedJSON) {
      return
    }
    // 检查是否存在设置里的属性
    if (loadedJSON.downloadThread === undefined) {
      return msgBox.error(lang.transl('_格式错误'))
    }
    // 开始恢复导入的设置
    this.reset(loadedJSON)
    toast.success(lang.transl('_导入成功'))
  }

  // 有些帮助信息是只显示一次的，这里可以让它们再次显示
  // 主要是通过 showOneTimeMsg.show 显示的帮助
  private resetHelpTip() {
    this.setSetting('tipHowToUse', true)
    this.setSetting('tipAltXToShowControlPanel', true)
    this.setSetting('tipPreviewWork', true)
    this.setSetting('tipHotkeysViewLargeImage', true)
    this.setSetting('tipAltSToSelectWork', true)
    this.setSetting('tipMarqueeToSelectWork', true)
    this.setSetting('tipAltEToExcludeWork', true)
    this.setSetting('tipMarqueeToExcludeWork', true)
    this.setSetting('tipHowToCrawlUserWorks', true)
    this.setSetting('tipImageViewer', true)
    this.setSetting('tipBookmarkButton', true)
    this.setSetting('tipBookmarkManage', true)
    this.setSetting('tipOpenWikiLink', true)
    this.setSetting('tipCloseAskFileSaveLocationOnce', true)
    this.setSetting('tipCloseAskFileSaveLocation', true)
    this.setSetting('tipPinOption', true)
    this.setSetting('tipCopyWorkInfoButton', true)
    this.setSetting('tipButtonsOnThumbnail', true)
    this.setSetting('tipManuallyExcludeWorks', true)

    msgBox.show(lang.transl('_重新显示帮助的说明'), {
      title: lang.transl('_重新显示帮助'),
    })
    toast.success(lang.transl('_已重置帮助信息'))
  }

  // 重置设置 或者 导入设置
  // 可选参数：传递一份设置数据，用于从配置文件导入，恢复设置
  private reset(data?: XzSetting) {
    this.assignSettings(data ? data : this.defaultSettings)
    EVT.fire('resetSettingsEnd')
    toast.success(lang.transl('_已重置设置'))
  }

  /** 更新设置项的值 */
  // 注意：其他模块应该通过这个方法更改设置，这样才能够：
  // 1. 触发 settingChange 事件，让其他模块能够监听到该设置的变化
  // 2. 让下载器持久保存修改后的设置
  // 3. 进行类型转换，以及兼容一些旧设置
  // 这里面有一些处理兼容性和类型转换的代码，主要目的：
  // 1. 兼容旧版本的设置。读取旧版本的设置时，将其转换成新版本的设置。例如某个设置在旧版本里是 string 类型，值为 'a,b,c'。新版本里是 string[] 类型，这里会自动将其转换成 ['a','b','c']
  // 2. 减少额外操作。例如某个设置的类型为 string[]，其他模块可以传入 string 类型的值如 'a,b,c'，而不必先把它转换成 string[]
  public setSetting(key: SettingKeys, value: SettingValue) {
    // 把旧版本里已经废弃的设置名转换成新的设置名，这样旧设置的值会被迁移到新的设置项上，而不是被丢弃
    key = convertOldSettings.convertKey(key) as SettingKeys

    // 如果当前版本的默认设置里不存在这个 key，就直接返回。
    // 基于这一点，可以从默认设置里删除旧设置里 deprecated 的 key 的两种情况是：
    // 1. 不需要从这个 key 里继承旧的设置；
    // 2. 需要继承旧的设置，并且上面的 convertOldSettings.convertKey 会把它转换为新的 key，
    // 所以旧 key 不需要一直留着。
    //
    // 不应该从默认设置里删除旧 key 的情况是：
    // 需要从这个 key 里继承旧的设置，并且 convertOldSettings.convertKey 不会把它转换为新的 key。
    // 如果此时删除了旧的 key，这里就会直接返回，不会继承旧的设置。
    if (!this.allSettingKeys.includes(key)) {
      return
    }

    const keyType = typeof this.defaultSettings[key]
    const valueType = typeof value

    // 把旧的设置值转换为新的设置值。需要转换的值都是 string 类型
    if (valueType === 'string') {
      value = convertOldSettings.convertString(key, value as string)
    }

    // 如果存在旧的 ugoiraSaveAs 设置，就使用它的值来设置一些新的设置的状态
    if (key === 'ugoiraSaveAs') {
      this.settings.ugoiraSaveAsWebM = value === 'webm'
      this.settings.ugoiraSaveAsWebP = value === 'webp'
      this.settings.ugoiraSaveAsGIF = value === 'gif'
      this.settings.ugoiraSaveAsAPNG = value === 'apng'
      this.settings.ugoiraSaveAsZIP = value === 'zip'
      this.settings.ugoiraSaveAsUgoira = false
    }

    // 如果存在旧的 novelSaveAs 设置（单选），就使用它的值来设置新设置（多选）的状态
    if (key === 'novelSaveAs') {
      this.settings.novelSaveAsEPUB = value === 'epub'
      this.settings.novelSaveAsTXT = value === 'txt'
    }

    // 将传入的值转换成选项对应的类型
    if (keyType === 'string' && valueType !== 'string') {
      value = value.toString()
    }

    if (keyType === 'number' && valueType !== 'number') {
      // 时间是需要特殊处理的 number 类型
      if (key === 'postDateStart' || key === 'postDateEnd') {
        if (valueType === 'string') {
          if (value === '') {
            // 如果日期是空字符串，则替换为默认值
            value = this.defaultSettings[key]
          } else {
            // 把日期字符串转换成时间戳
            const date = new Date(value as string)
            if (isNaN(date.getTime())) {
              const msg = lang.transl('_日期和时间的值不正确') + ' ' + key
              return msgBox.error(msg)
            }
            value = date.getTime()
          }
        }
      } else {
        // 处理普通的 number 类型
        if (this.floatNumberKey.includes(key)) {
          value = Number.parseFloat(value as any)
        } else {
          value = Number.parseInt(value as any)
        }
      }

      if (isNaN(value as number)) {
        if (key === 'autoExportSettingsInterval') {
          value = this.defaultSettings[key]
        } else {
          const msg = lang.transl('_设置的值不正确需要是数字') + ' ' + key
          return msgBox.error(msg)
        }
      }
    }

    if (keyType === 'boolean' && valueType !== 'boolean') {
      value = !!value
    }

    // 处理数组类型的值
    if (Array.isArray(this.defaultSettings[key])) {
      if (this.stringArrayKeys.includes(key)) {
        // 把字符串转换成 string[]
        if (valueType === 'string') {
          value = Utils.string2array(value as string)
        }
      }

      // 处理 number[] 类型的设置项
      if (this.numberArrayKeys.includes(key)) {
        // 把数组转换成 number[]
        if (Array.isArray(value)) {
          value = (value as any[]).map((val: string | number) => {
            if (typeof val !== 'number') {
              return Number(val)
            } else {
              return val
            }
          })
        } else {
          const msg = lang.transl('_设置的值不正确需要是数组') + ' ' + key
          return msgBox.error(msg)
        }
      }
    }

    // 对于一些不合法的值，重置为默认值
    if (key === 'downloadThread') {
      if ((value as number) < 1) {
        value = 1
      }
      if ((value as number) > Config.downloadThreadMax) {
        value = Config.downloadThreadMax
      }
    }

    if (key === 'slowCrawlDelay' && (value as number) < 1000) {
      value = 1000
    }

    if (key === 'downloadInterval' && (value as number) < 0) {
      value = 0
    }

    if (key === 'downloadInterval' && (value as number) > 3600) {
      value = 3600
    }

    if (key === 'downloadIntervalOnWorksNumber' && (value as number) < 0) {
      value = 0
    }

    if (key === 'fullNameLengthLimit') {
      // 考虑到 id 的长度已经达到了十几位，所以不允许把文件名的长度设置为小于 20 的值
      if ((value as number) < 20) {
        value = this.defaultSettings[key]
      }
      // 虽然理论上限是 256 个字符，但是盘符、路径符号、以及浏览器下载目录都会占据长度，所以实际上限制在 250
      if ((value as number) > 250) {
        value = 250
      }
    }

    if (
      key === 'onlyCrawlFirstFewImagesCount' ||
      key === 'onlyCrawlLastFewImagesCount' ||
      key === 'doNotCrawlFirstImagesCount' ||
      key === 'doNotCrawlLastImagesCount' ||
      key === 'bmkAfterDLImageLimit'
    ) {
      if ((value as number) < 1 || isNaN(value as number)) {
        value = 1
      }
    }

    if (key === 'previewResultPageSize') {
      const pageSize = value as number
      value =
        Number.isFinite(pageSize) && pageSize >= 1
          ? Math.floor(pageSize)
          : this.defaultSettings[key]
    }

    if (key === 'coloredRatio') {
      // 取值范围是 1 - 100，超过范围时使用默认值
      const ratio = Math.floor(value as number)
      value =
        Number.isFinite(ratio) && ratio >= 1 && ratio <= 100
          ? ratio
          : this.defaultSettings[key]
    }

    if (key === 'borderWidth' && (value as number) < 1) {
      value = this.defaultSettings[key]
    }

    if (
      key === 'folderForMultiImageWorksImageNumber' &&
      (value as number) < 1
    ) {
      value = this.defaultSettings[key]
    }

    if (key === 'setWidthAndOr' && value === '') {
      value = this.defaultSettings[key]
    }

    if (key === 'singleEPUBFileSizeLimit') {
      const v = value as number
      if (isNaN(v) || v < 100 || v > 1000) {
        value = this.defaultSettings[key]
      }
    }

    if (key === 'autoExportSettingsInterval') {
      const v = value as number
      if (isNaN(v) || v < 1 || v > 8760) {
        value = this.defaultSettings[key]
      }
    }

    if (key === 'folderForMultiImageWorksRule' || key === 'r18FolderName') {
      value = (value as string).replaceAll('{id}', '{pid}')
    }

    if (key === 'borderColor') {
      if (value === '' || (value as string).startsWith('#') === false) {
        value = this.defaultSettings[key]
      }
    }

    if (key === 'namingRuleList' && (value as string[]).length === 0) {
      value = [Config.defaultNameRuleForArtwork]
    }
    if (key === 'namingRuleListForNovel' && (value as string[]).length === 0) {
      value = [Config.defaultNameRuleForNovel]
    }

    // 更改设置
    ;(this.settings[key] as any) = value

    // 当修改某些设置时，顺便修改依赖它的设置
    if (key === 'withTag') {
      this.settings.withTagBoolean = value !== 'none'
    }
    if (key === 'restrict') {
      this.settings.restrictBoolean = value === 'yes'
    }

    if (key === 'ratio') {
      this.settings.userSetChecked = value === 'userSet'
    }

    // 触发设置变化的事件
    EVT.fire('settingChange', { name: key, value: value })
  }
}

const self = new Settings()
const settings = self.settings
const setSetting = self.setSetting.bind(self)
const exportSettings = self.exportSettings.bind(self)

export { settings, setSetting, exportSettings, SettingKeys }
