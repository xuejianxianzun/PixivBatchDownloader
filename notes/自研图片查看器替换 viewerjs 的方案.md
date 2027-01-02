# 自研图片查看器替换 viewerjs 的方案

日期：2027-01-01
状态：已实现。交互已在独立的无头 Chrome 里用桩模块验证，尚未在装了扩展的真实 Pixiv 页面里验收

## 1. 目标

用本项目自己的图片查看器替换 Viewer.js 1.3.5（`src/static/lib/viewer.min.js`）。

- 只覆盖本项目需要的功能，只用于 PC 端。
- TypeScript + Pointer Events，无第三方依赖，打包进 `content.js`。
- 在用户可感知的层面上保持功能和行为一致，不复刻旧库的全部功能和内部行为。
- 允许和本项目的其他模块耦合。

## 2. 现状

### 2.1 组成

| 文件 | 作用 |
| --- | --- |
| `src/static/lib/viewer.min.js` | Viewer.js 1.3.5。**改过**：滚轮在图片上是缩放，在图片外是切换图片（提交 `690cf05c`） |
| `src/static/style/viewer.min.css` | 库的默认样式（提交 `690cf05c` 里也改过） |
| `src/ts/ImageViewer.ts` | 取作品数据、生成隐藏的缩略图列表喂给库、添加按钮和快捷键、用库的接口模拟 1:1 模式 |
| `src/ts/ImageViewer.d.ts` | 库的类型声明 |
| `src/style/imageViewer.less` | 覆盖库的样式。里面混有一条缩略图列表（`#viewerWarpper`）的样式 |

注意区分：多图作品页面下方的缩略图列表（`DisplayThumbnailListOnMultiImageWorkPage`，id 为 `viewerWarpper`）不属于图片查看器，只是它的一个调用方。

### 2.2 调用方

三处调用的参数实际上完全一样（`imageSize: settings.magnifierSize`、`autoStart: true`、`showLoading: true`），只有作品 id 和索引不同：

| 调用方 | 是否指定索引 |
| --- | --- |
| `buttonsOnThumb/ButtonsOnArtworkThumbOnPC.ts`（缩略图上的放大按钮） | 否 |
| `buttonsOnThumb/ButtonsOnArtworkPage.ts`（作品页大图旁的放大按钮） | 是 |
| `pageFunciton/DisplayThumbnailListOnMultiImageWorkPage.ts`（点击缩略图） | 是 |

### 2.3 需要保留的功能和行为

**打开与关闭**

- 数据优先用 `cacheWorkData`，没有缓存时显示全屏 loading；请求失败显示 toast。支持 `Unlisted` 页面。
- 没有指定索引时，显示 `states.indexRecord[workId]` 记录的那张；切换图片时更新记录。
- 首次使用时显示快捷键说明（`showOneTimeMsg`，`tipImageViewer`）。
- 关闭方式：右上角按钮、`Esc`、点击图片外的空白处。
- 打开期间页面不能滚动。
- 页面切换（`pageSwitch`）时查看器保持打开。

**图片显示与缩放**

- 默认缩放到「视口减去底部栏」区域的 90% 以内并居中，小图不放大。
- 1:1 模式：切换图片后依然保持；图片高度超过视口时从顶部开始显示。每次打开查看器时重置为关闭。
- 滚轮在图片上、`↑` `↓`：每次缩放 1.1 倍。滚轮以指针位置为中心，且 95% ~ 105% 之间吸附到 100%。范围 1% ~ 10000%。
- 鼠标在显示区域按住即可拖动图片。
- 窗口尺寸变化时重新布局。
- 没有过渡动画。

**切换图片**

- `←` `→`、屏幕两侧的按钮、滚轮在图片外、点击底部缩略图。全部首尾循环。
- 图片加载完成后预加载下一张。

**底部栏**

- 标题：`上传日期 文件名 (宽 × 高)`，日期格式用 `settings.dateFormat`。
- 按钮：1:1、作品信息、复制链接、复制摘要、点赞、收藏、下载当前图片、下载作品。已点赞、已收藏时高亮。
- 缩略图栏：50 × 50（`object-fit: contain`），当前项居中高亮。只有一张图片时不显示，但保留占位。

**快捷键**

| 按键 | 功能 |
| --- | --- |
| `Esc` | 关闭 |
| `←` `→` | 上一张、下一张 |
| `↑` `↓` | 放大、缩小 |
| `F` | 切换 1:1 模式 |
| `C` | 下载当前图片 |
| `D` | 下载这个作品 |
| `L` | 复制作品链接 |
| `B` | 收藏 |
| `Alt + C`（可自定义） | 复制图片和作品信息（`commandCopyWorkInfo`） |

收藏面板打开时，查看器不响应任何快捷键。

**与其他模块的联动（接口保持不变）**

| 接口 | 使用方 |
| --- | --- |
| `states.imageViewerIsShow` | `BookmarkPanel`（使用暗色主题）、`CopyButtonOnWorkPage`、`QuickBookmark` |
| `states.indexRecord` | `PreviewWork`、`ShowOriginSizeImage`、缩略图按钮 |
| `EVT.toggleImageViewerDetailInfo` / `hideImageViewerDetailInfo` | `PreviewWorkDetailInfo`。点击其他工具栏按钮或关闭查看器时隐藏面板 |
| `EVT.crawlIdList` | 下载当前图片或整个作品 |
| `copyWorkInfo`、`likeWork`、`bookmark`、`bookmarkPanel`、`downloadOnClickBookmark` | 按钮功能 |

### 2.4 现有问题（新版一并解决）

1. 按 `L` 复制链接时，日志区域也会切换显示：`HotkeyListener` 在 `window` 捕获阶段先收到按键，查看器在 `document` 冒泡阶段的 `stopPropagation` 拦不住它。用户把其他一级快捷键设为 `F`、`C`、`D`、`B` 时也会同时触发两边。
2. 每次打开都 `new ImageViewer`，`document` / `window` 上的键盘监听不断累积。
3. 1:1 模式下改变窗口尺寸，图片变回自适应，但状态仍是 1:1。
4. 图片外的横向滚轮（`deltaY === 0`）会切到上一张。
5. 图片加载超过 1 秒时，先按另一套 CSS 尺寸显示，加载完成后跳到最终位置。
6. 删除旧实例时按 `.viewer-container` 查找，可能误删页面或其他脚本的 Viewer.js 实例。
7. 在空白处按住拖动后松开，也会触发关闭（已确认）。
8. 遮罩实际是两层 `rgba(0,0,0,0.8)` 叠加（约 0.96）。

## 3. 已确认的决定

| 事项 | 决定 |
| --- | --- |
| 退出 1:1 模式后的布局 | 和首次打开一致（不遮挡底部栏）。现在是按整个视口的 90% 缩放 |
| 双击图片 | 等同于按 `F`：切换并记住 1:1 模式 |
| `Ctrl+0` / `Ctrl+1` | 去掉（让浏览器的恢复缩放可用） |
| 触摸屏手势 | 保留：双指缩放、单指滑动切图 |
| `1:1` `✩` `↓` `↓↓↓` 按钮 | 保持文字 |
| 上一张、下一张、关闭 | 库的 PNG 图标换成 SVG 线条图标 |

## 4. 新版设计

### 4.1 文件结构

```
src/ts/imageViewer/
  ImageViewer.ts         对外单例：打开/关闭、取数据、DOM 骨架、键盘、缩略图栏、模块联动
  ImageViewerStage.ts    大图区域：加载、布局、缩放、拖动、触摸、滚轮、双击
  ImageViewerToolbar.ts  工具栏按钮及其功能
  ImageViewerMath.ts     布局和缩放计算（纯函数，可单元测试）
src/style/imageViewer.less   重写，类名统一用 ppd-imageViewer 前缀
tests/image-viewer-math.test.cjs
```

### 4.2 使用方式

不需要手动初始化。导入单例后直接调用：

```ts
import { imageViewer } from '../imageViewer/ImageViewer'

imageViewer.open('12345678', 2) // 显示第 3 张图片
imageViewer.open('12345678') // 显示上次查看的那一张
imageViewer.close()
imageViewer.isOpen
imageViewer.ownsKey(ev) // 这个按键是否由查看器处理，给 HotkeyListener 使用
```

- 图片尺寸在 `open` 时读取 `settings.magnifierSize`，调用方不再传配置。
- 首次 `open` 之前不创建 DOM、不绑定事件（`content.js` 也在 pixivision.net 运行）。
- 重复调用 `open` 时，只有最后一次请求生效（用递增的请求序号丢弃过期结果）。
- `close` 时移除 DOM 和监听器、取消未完成的图片请求、恢复页面滚动、复位 `states.imageViewerIsShow`、隐藏详情面板。

### 4.3 DOM 结构

```
div.ppd-imageViewer                fixed，铺满视口，z-index 2015，touch-action: none
├─ div.ppd-imageViewer-stage       大图和加载动画
├─ button.ppd-imageViewer-close
├─ button.ppd-imageViewer-prev
├─ button.ppd-imageViewer-next
└─ div.ppd-imageViewer-footer
   ├─ div.ppd-imageViewer-title
   ├─ div.ppd-imageViewer-toolbar
   └─ ul.ppd-imageViewer-thumbnails
```

不使用 `<dialog>.showModal()`：它进入浏览器的顶层（top layer），会盖住 MsgBox、收藏面板、详情面板和 toast。

### 4.4 布局与缩放

状态：`index`、`originalSize`、`scale`、`x`、`y`。

- 自适应：可用区域为 `(视口宽, 视口高 - 底部栏高)`；`scale = min(1, 0.9 * min(可用宽 / 原宽, 可用高 / 原高))`，在可用区域内居中。
- 1:1：`scale = 1`，在可用区域内居中；图片高于可用区域时 `y = 0`。
- 切换图片、窗口尺寸变化：按 `originalSize` 重新布局。
- `F` / 1:1 按钮 / 双击：翻转 `originalSize`。进入 1:1 时以图片当前中心缩放（保留拖动位置）；退出时回到自适应布局（重新居中）。
- 定点缩放：缩放前后，指针下的图片像素位置不变。

图片用 `width` / `height` 控制大小，用 `transform: translate()` 控制位置（不用 `scale()`，避免大图模糊）。

加载过程：设置 `src` 后显示加载动画；拿到 `naturalWidth` 就按最终布局显示（逐步加载），不再中途跳动；加载完成后关闭动画并预加载下一张；加载失败时停止动画。切换图片时移除旧 `img` 并清空其 `src`。

动图：先按静态的第一帧完成布局，然后由 `PreviewUgoira` 加载 zip（尺寸同样取决于 `settings.magnifierSize`）并在画布上播放。画布使用帧的原始尺寸，显示尺寸和位置与静态图片一致，所以缩放、1:1、拖动无需重绘。标题里的文件名会在拿到动图的 meta 数据后换成实际播放的 zip 文件名。标题右侧用饼图显示播放进度，按 meta 里全部帧的时长计算，所以边加载边播放时显示的也是相对于整个动图的位置。

### 4.5 指针和滚轮

- 只处理主按键。`pointermove` / `pointerup` 监听在 `window` 上，拖到底部栏或窗口外也能继续处理。
- `pointerdown` 只对鼠标调用 `preventDefault()`。对触摸调用会导致点按、双击不产生 `click`、`dblclick` 事件。
- 单指针：拖动图片。
- 双指针：以两指中点为中心缩放。
- 触摸滑动切图：单指、多于一张图片、且图片完整位于视口内时，横向位移大于纵向（阈值约 10px）则切换，一次手势只切一张。
- 点击空白处关闭：仅当在空白处按下并松开、期间没有拖动。
- 双击图片：同 `F`，鼠标和触摸屏都适用。
- 滚轮（监听整个查看器，节流 50ms）：在图片上缩放，其他位置切换图片，忽略 `deltaY === 0`。

### 4.6 键盘

- `open` 时在 `window` 捕获阶段添加一个监听器，`close` 时移除。
- 收藏面板打开、或带任意修饰键时忽略。
- 处理过的按键执行 `preventDefault` 和 `stopPropagation`。
- `HotkeyListener` 增加判断：`imageViewer.ownsKey(ev)` 为真时不派发一级快捷键。这解决 2.4 的问题 1。
- 不再需要关闭库内部键盘响应的 hack。

与现在的差别：`Alt + ←` / `Alt + →` 不再用于切换图片，恢复浏览器的后退、前进。

### 4.7 样式

按现有外观重写，不再覆盖库样式，也不需要 `!important`。

| 元素 | 样式 |
| --- | --- |
| 遮罩 | `rgba(0,0,0,0.96)` 单层 |
| 标题 | `#ddd`，13px，背景 `rgba(0,0,0,0.7)`，圆角胶囊，超长省略 |
| 工具栏按钮 | 32px 圆形，间距 2px，背景 `rgba(0,0,0,0.5)`，悬停 `--blue-buttons-bg` |
| 1:1 模式开启时的 `1:1` 按钮 | 蓝色背景（同悬停） |
| 已点赞、已收藏 | `--beautify-blue` |
| 上一张、下一张 | 100px 圆形，两侧各露出 30px，`top: 40%`，背景 `rgba(60,60,60,0.75)`，悬停蓝色 |
| 关闭按钮 | 80px 圆形，右上角露出四分之一，背景同上一张、下一张，悬停蓝色 |
| 缩略图栏 | 背景 `rgba(0,0,0,0.3)`，未选中透明度 0.5，悬停 0.75，选中 1 |
| 拖动区域光标 | `grab` / `grabbing` |

图标：关闭用现有的 `#close`；左右箭头优先把现有的箭头图标旋转 90°，外观不合适再新增 SVG 图标。

缩略图栏的图片使用 `loading="lazy"`。

## 5. 改动清单

**新增**：4.1 列出的 TS 文件和测试。

**修改**

- 2.2 的三个调用方：改为 `imageViewer.open(...)`。
- `content.ts`：按需调整导入。
- `HotkeyListener.ts`：见 4.6。
- `src/style/imageViewer.less`：重写。`.theme-dark #viewerWarpper { border: none }` 移到 `DisplayThumbnailListOnMultiImageWorkPage.less`；删除没有引用的 `.rotate360` 类（`Loading.less` 用的是同名 keyframes，不受影响）。
- `src/manifest.json`：移除 `style/viewer.min.css` 和 `lib/viewer.min.js`。
- `langText.ts`：`_第三方库说明` 删除 Viewer.js（6 种语言）；`_图片查看器的快捷键列表` 的 `F` 一行补充「或双击图片」。
- `notes/下载器里的层级（z-index）一览.md`：2015 改由 less 定义，删除 `.viewer-loading` 一行。

**删除**

- `src/ts/ImageViewer.ts`、`src/ts/ImageViewer.d.ts`
- `src/static/lib/viewer.min.js`、`src/static/style/viewer.min.css`
- `dist/lib/viewer.min.js`、`dist/style/viewer.min.css`：`pack.js` 只覆盖不删除，必须手动删，否则会打进发布包
- `package.json` 里的 `viewerjs` 依赖（`npm uninstall viewerjs`）

**不在本次范围**：缩略图列表的 `viewerWarpper`、`Config.ImageViewerLI` 这两个历史命名。

## 6. 验证

- `npm test`：`tests/image-viewer-math.test.cjs` 覆盖布局和缩放计算。
- 无头 Chrome + 桩模块（临时脚本，不在仓库里）：布局、键盘、鼠标点击与拖动、双击、滚轮、缩略图和按钮、触摸滑动与缩放。
  - 注意：CDP 的 `Input.synthesizeTapGesture` 在无头模式下不产生 `click`，模拟点按要用 `Input.dispatchTouchEvent`。

## 7. 待在真实页面里验收

- [ ] 三个入口都能打开，索引正确；不指定索引时恢复上次查看的图片
- [ ] 单图、多图（含 100 张以上）、动图、超长竖图、超宽横图、小图
- [ ] `regular` 和 `original` 两种尺寸设置；大图加载过程中的显示
- [ ] 查看器里按 `L` 不再切换日志区域
- [ ] 点赞、收藏（含收藏面板）、下载、复制链接、复制摘要
- [ ] 作品信息面板显示、隐藏正确
- [ ] 首次使用时的快捷键说明
- [ ] 实体触摸屏手势

验收完成。
