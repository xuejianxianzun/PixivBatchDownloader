const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')
const ts = require('typescript')

/** 执行真实的 ImageViewerMath 模块。它是纯计算模块，没有依赖 */
const exports_ = {}
vm.runInNewContext(
  ts.transpileModule(
    fs.readFileSync(
      path.join(__dirname, '../src/ts/imageViewer/ImageViewerMath.ts'),
      'utf8'
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }
  ).outputText,
  { exports: exports_ }
)
const { stepScale, fitTransform, originalTransform, zoomAt } = exports_

const viewport = { width: 1000, height: 900 }
const footerHeight = 100

/** 跨 realm 的对象转成当前 realm 的对象 */
const plain = (obj) => ({ ...obj })

test('fitTransform 把大图缩放到底部栏上方区域的 90% 并居中', () => {
  const t = fitTransform({ width: 1000, height: 2000 }, viewport, footerHeight)
  assert.deepEqual(
    [t.scale, t.x, t.y].map((n) => Math.round(n * 1000) / 1000),
    [0.36, 320, 40]
  )
})

test('fitTransform 不放大小图', () => {
  assert.deepEqual(
    plain(fitTransform({ width: 200, height: 100 }, viewport, footerHeight)),
    { scale: 1, x: 400, y: 350 }
  )
})

test('originalTransform 超高的图片从顶部开始显示', () => {
  // 图片高度超过底部栏上方区域 (800)，但没有超过视口 (900)
  const t = originalTransform(
    { width: 400, height: 850 },
    viewport,
    footerHeight
  )
  assert.deepEqual(plain(t), { scale: 1, x: 300, y: 0 })
})

test('originalTransform 以指定的中心点放置图片', () => {
  const t = originalTransform(
    { width: 400, height: 200 },
    viewport,
    footerHeight,
    { x: 600, y: 300 }
  )
  assert.deepEqual(plain(t), { scale: 1, x: 400, y: 200 })
})

test('zoomAt 保持缩放中心处的图片内容不动', () => {
  const before = { scale: 0.5, x: 100, y: 50 }
  const point = { x: 300, y: 250 }
  const after = zoomAt(before, 2, point)
  // 缩放前后，point 对应的图片像素坐标相同
  assert.equal(
    (point.x - after.x) / after.scale,
    (point.x - before.x) / before.scale
  )
  assert.equal(
    (point.y - after.y) / after.scale,
    (point.y - before.y) / before.scale
  )
})

test('stepScale 接近 100% 时吸附，并限制范围', () => {
  assert.equal(stepScale(0.92, true), 1)
  assert.equal(stepScale(1.08, false), 1)
  assert.equal(stepScale(1, true), 1.1)
  assert.equal(stepScale(100, true), 100)
  assert.equal(stepScale(0.01, false), 0.01)
})
