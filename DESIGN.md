# lofi 风格改版设计说明

把站点从"默认技术博客"改成 lofi 插画感，视觉参考是那杯 3D→2D 卡通渲染的冰可乐。
本文是设计规范与落地计划，实施前请先看第 8 节的阶段划分。

可交互的设计稿：`/Users/kele/Documents/cola/lofi-blog-demo/index.html`
（顶部演示条可切换 首页 / 文章页 / 明暗主题；也可用 `?view=post&theme=dark` 直达。）

## 1. 目标与原则

1. **lofi 只加在"外框和氛围"上，文章正文保持干净。** 这是技术博客，公式和代码块一糊就废。
2. **可读性优先于氛围。** 正文对比度不低于 4.5:1；颗粒、暗角不得盖住代码与公式。
3. **不引入运行时依赖。** 纯 CSS + 少量原生脚本，不加框架、不加字体文件。
4. **明暗两套都要成立**，并且沿用现有的 `data-theme` / `data-font` 切换机制，不新增第三种状态。
5. **动效克制。** 文章页的装饰动效必须静止，并遵循 `prefers-reduced-motion`。

## 2. 从参考图提取的视觉语言

| 要素 | 做法 |
| --- | --- |
| 配色 | 黄昏渐变 + 墨线 + 可乐琥珀强调 + 冰蓝点缀 |
| 形体 | 纯平色块、2–3 阶硬边阴影、细墨线描边 |
| 构图 | 一个大圆盘 + 一个平涂"桌面"色块 + 硬边椭圆投影 |
| 质感 | 胶片颗粒、轻微褪色、暗角 |

## 3. 设计变量

写进 `src/styles/global.css` 的 `:root`，暗色值同步到该文件与 `src/components/BaseHead.astro`（见第 7 节）。

### 亮色

| 变量 | 值 | 用途 |
| --- | --- | --- |
| `--paper` | `#fbf0e2` | 页面底色（暖米白，非纯白） |
| `--paper-2` | `#f6e3cd` | 卡片 / 表格表头底 |
| `--paper-3` | `#fff8ee` | 代码块 / 公式 / 按钮底 |
| `--ink` | `#2b1626` | 正文与标题 |
| `--ink-soft` | `#6f4d58` | 次要文字（日期、摘要） |
| `--line` | `#2b1626` | 描边 |
| `--shadow` | `#2b1626` | 硬阴影 |
| `--accent` | `#7d361a` | 链接、强调（替换原 `#2337ff`） |
| `--accent-2` | `#e79679` | 标签、hover |
| `--ice` | `#bfe3ec` | 点缀色（代码里的类型名等） |
| `--sun` | `#fbdcae` | 圆盘 |

### 暗色

| 变量 | 值 |
| --- | --- |
| `--paper` | `#2a2038` |
| `--paper-2` | `#352a47` |
| `--paper-3` | `#221a2e` |
| `--ink` | `#f3e3d3` |
| `--ink-soft` | `#dcc4c0` |
| `--line` | `#5b4870` |
| `--shadow` | `#140f1d` |
| `--accent` | `#f0a58c` |
| `--accent-2` | `#e79679` |
| `--ice` | `#9fc8d6` |
| `--sun` | `#e9e2f2`（圆盘变"月亮"） |

### 黄昏渐变（首页 hero）

`#46375f → #9a6285 → #e79679 → #f7c99c`（自上而下）；桌面色块 `#9d5f58`；投影 `#77434a`。

### 形状变量

```css
--shadow-hard: 4px 4px 0 var(--shadow);     /* 卡片、代码块、按钮 */
--shadow-hard-sm: 2px 2px 0 var(--shadow);  /* 列表行、小元素 */
--radius: 8px;
--border: 2px solid var(--line);
```

**硬阴影是这次改版的核心**：去掉 `global.css` 里现有的三层模糊 `--box-shadow`，全部换成无模糊的偏移阴影。描边统一 2px。按钮/列表行在 hover 时阴影外扩 1px、按下时内收，模拟赛璐璐片的"叠层"手感。

## 4. 组件规范

- **页头**：底色 `--paper`，下边框 2px 墨线；当前页用 3px 强调色下划线；站点图标保留现有的冰可乐图，加描边和 6px 圆角。
- **首页 hero**：全宽渐变带 + 右上角圆盘（`border-radius: 50%`，2px 描边）+ 底部平涂桌面色块。文案放在一张 `--paper-3` 卡片里（描边 + 硬阴影），保证明暗两套下文字都清晰；右侧放 lofi 冰可乐插画，同样带描边和硬阴影。
- **卡片（Projects）**：`--paper-2` 底 + 描边 + 硬阴影；标签为 1.5px 描边胶囊，重点标签用 `--accent-2` 填充。
- **文章列表**：整行可点，左侧等宽日期、右侧标题 + 一行摘要；阴影用小号。
- **文章页**：版心 720–760px。标题下放日期与标签；正文区不加任何装饰。
  - 标题层级：`h2` 下方加一条 2.2em 宽、4px 高的强调色短横；章节编号用等宽 + 强调色。
  - 引用块：2px 描边、左侧 6px 强调边、`--paper-2` 底。
  - 表格：单元格 2px 描边，表头 `--paper-2` 底。
  - 代码块：2px 描边 + 硬阴影，底色沿用 Shiki 主题（已换成 `one-light` / `one-dark-pro`）；行号与现有实现一致，`defaultColor: false` 与 `--shiki-light` / `--shiki-dark` 的变量机制保持不变。
  - 公式（KaTeX）：加与代码块同款的外框；正文内公式不动。
  - 交互演示（`CoinsGame`、`Hamming84Demo`）：按钮与硬币改为平涂 + 描边 + 硬阴影，替换现有 `--game-*` / `--coin-*` 变量即可。
- **页脚**：`--paper-2` 底 + 2px 上边框。
- **圆盘**：只在首页 hero 出现，**不要压在正文文字后面**。

## 5. 后期层（颗粒 / 暗角）

- 两个 `position: fixed; inset: 0; pointer-events: none` 的全屏层，`z-index` 低于内容。
- 颗粒：内联 SVG `feTurbulence` 噪点，`mix-blend-mode: overlay`，`opacity ≈ 0.09`。
- 暗角：径向渐变，边缘不超过 22% 黑度。
- **代码块与公式的层级必须高于颗粒层**（`position: relative; z-index` 更高），确保代码和公式完全不被颗粒覆盖。
- 颗粒动画只在首页开启；文章页保持静态。`@media (prefers-reduced-motion: reduce)` 下全部关闭。
- 不要用 `filter` 挂在 `body` 上做颗粒（会创建层叠上下文并影响 `position: sticky`）。

## 6. 无障碍与性能

- 正文 / 背景对比度 ≥ 4.5:1，大字号 ≥ 3:1；hero 文案放在卡片里而不是直接压在渐变上。
- 颗粒层不拦截指针事件，不影响文本选择与复制。
- 不新增字体文件，继续用系统字体栈；不新增 JS 依赖。
- 图片沿用现有优化方式；hero 插画控制在 200KB 以内（已压成 `public/iced-cola-lofi.webp`，约 88KB）。

## 7. 需要同步修改的位置

| 文件 | 改动 |
| --- | --- |
| `src/styles/global.css` | `:root` 变量、`.prose` 相关块、Shiki 配色选择 |
| `src/components/BaseHead.astro` | `--page-bg`（亮 `#fbf0e2` / 暗 `#2a2038`） |
| `src/components/Header.astro` | 边框、导航下划线、图标描边 |
| `src/components/Footer.astro` | 底色与上边框 |
| `src/pages/index.astro` | hero 结构、卡片化文案、插画 |
| `src/layouts/BlogPost.astro` | 文章页外框（标题区；实际未改动，标题区保持原样） |
| `src/components/TableOfContents.astro` | 目录分隔线（1px 灰线 → 2px 墨线） |
| `src/components/CoinsGame.astro`、`Hamming84Demo.astro` | `--game-*` / `--coin-*` 变量 |
| 新增 `src/components/LofiBackdrop.astro` | 颗粒层 + 暗角层（圆盘在首页 hero 里，由 `index.astro` 负责） |

**坑**：`global.css` 里的暗色值有**两份**（`:root[data-theme='dark']` 与 `@media (prefers-color-scheme: dark)` 下的 `:root:not([data-theme='light'])`），`BaseHead.astro` 里也有一份早期背景色。三处必须一起改，否则在"跟随系统"和"手动切换"两种路径下会出现不一致。`--font-body` 的 `data-font` 机制不动。

## 8. 分阶段实施

- **阶段 1（低风险，先做）**：换阴影 + 换配色。只改 `global.css` 与 `BaseHead.astro` 的变量，卡片/代码块/引用块套描边与硬阴影。观感变化最大、风险最低。
- **阶段 2**：首页 hero（渐变、圆盘、桌面、文案卡片、插画）+ 页头页脚。
- **阶段 3**：颗粒层、暗角层、首页颗粒动画 + 无障碍约束。
- **阶段 4**：文章页外框、Shiki 配色、表格与公式外框。
- **阶段 5**：交互演示组件重绘。

每个阶段结束后跑一次验收（见第 9 节），确认没问题再进下一阶段。

## 9. 验收清单

- `npm run check` 通过。
- `npm run test:e2e` 通过（会自行 build + preview，端口 4399，不需要手动起服务）。
- 明 / 暗 / 跟随系统三种路径下配色一致；字体切换仍然可用。
- 正文、代码、公式在颗粒层下依然清晰。
- 关闭动画或开启"减少动态效果"后页面无残留动效。
- 移动端（≤ 780px）hero 与列表不溢出、不错位。

## 10. 明确不做

- 不给正文文字加描边、阴影或抖动。
- 不在文章页做会动的颗粒。
- 不引入 CSS 框架、字体文件或前端运行时。
- 不改动现有路由、内容集合、RSS 与多语言结构。
