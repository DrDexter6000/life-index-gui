---
name: Life Index
description: 数字化人生档案馆 —— 天界故事书视觉系统
authority:
  human-source: "DESIGN.md"
  machine-contract: "design/tokens.json"
  implementation-layer: "src/styles/tailwind.css"
  snippet-policy: "tokens.json component HTML/CSS snippets are reference examples only"
colors:
  void: "#0a0c12"
  gold: "#ffe792"
  cyan: "#85fff2"
  coral: "#ffb4a6"
  lavender: "#C4B6FE"
  amber: "#F9873E"
  primary-text: "#e8eaf0"
  muted: "#8a8f9c"
  secondary-text: "#818695"
  nav-capsule-bg: "rgba(0, 0, 0, 0.16)"
  glass-border: "rgba(255, 255, 255, 0.08)"
  glass-border-hover: "rgba(255, 231, 146, 0.2)"
typography:
  logo:
    fontFamily: '"Cinzel", "Noto Serif SC", Georgia, serif'
    fontSize: "clamp(1.5rem, 4vw, 2rem)"
    fontWeight: 400
    lineHeight: 1.2
    letterSpacing: "0.35em"
    textTransform: "uppercase"
  nav-logo:
    fontFamily: '"Cinzel", "Noto Serif SC", Georgia, serif'
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0.15em"
    textTransform: "uppercase"
  nav-logo-mobile:
    fontFamily: '"Cinzel", "Noto Serif SC", Georgia, serif'
    fontSize: "0.72rem"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "0.13em"
    textTransform: "uppercase"
  telemetry:
    fontFamily: '"Geist Mono", "JetBrains Mono", "Courier New", monospace'
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: "0.04em"
  display:
    fontFamily: '"Cinzel", "Noto Serif SC", Georgia, serif'
    fontSize: "clamp(1.75rem, 5vw, 2.25rem)"
    fontWeight: 400
    lineHeight: 1.3
    letterSpacing: "0.08em"
  brand:
    fontFamily: '"Cinzel", "Noto Serif SC", Georgia, serif'
    fontWeight: 400
    lineHeight: 1.3
  control:
    fontFamily: '"Plus Jakarta Sans", "Noto Sans SC", system-ui, sans-serif'
    fontWeight: 500
    lineHeight: 1.2
  body:
    fontFamily: '"Noto Serif SC", "Songti SC", serif'
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.8
    letterSpacing: "normal"
  field-placeholder:
    fontFamily: '"Noto Serif SC", "Songti SC", serif'
    fontSize: "clamp(0.875rem, 0.9vw, 0.9375rem)"
    fontWeight: 400
    lineHeight: 1.8
    letterSpacing: "normal"
    fontStyle: "italic"
    textTransform: "none"
    maxPageTitleRatio: 0.8
  label:
    fontFamily: '"Geist Mono", "JetBrains Mono", "Courier New", monospace'
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1
    letterSpacing: "0.08em"
    textTransform: "uppercase"
  caption:
    fontFamily: '"Geist Mono", "JetBrains Mono", "Courier New", monospace'
    fontSize: "0.6875rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0.1em"
    textTransform: "uppercase"
rounded:
  icon: "12px"
  button: "16px"
  card: "24px"
  pill: "100px"
spacing:
  sm: "0.5rem"
  md: "1rem"
  lg: "1.5rem"
  xl: "2.5rem"
  content-max: "800px"
  container-max: "1200px"
geometry:
  nav-clearance: "5rem"
  nav-clearance-mobile: "4rem"
  page-top-mobile: "clamp(0.75rem, 2dvh, 1.25rem)"
  page-bottom-clearance: "3rem"
  hero-height: "max(0px, calc(100dvh - var(--layout-nav-clearance)))"
  hero-welcome-top-slot: "clamp(0.5rem, 2.5dvh, 1.5rem)"
  hero-prompt-bottom-slot: "clamp(8rem, 24dvh, 16rem)"
  write-editor-min-height: "min(224px, 28lvh)"
  write-editor-min-height-mobile: "min(144px, 18lvh)"
  zen-footer-band: "2.75rem"
  write-drawer-gap: "0.75rem"
surface:
  content-overlay-opacity: 0.80
  write-overlay-opacity: 0.60
  zen-dim: "rgba(0, 0, 0, 0.50)"
  top-nav-bg-gradient: "linear-gradient(180deg, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0.72) 46%, rgba(0,0,0,0.34) 78%, transparent 100%)"
  nav-blur: "blur(9px) saturate(140%)"
  chart-tooltip-blur-max: "8px"
  ether-surface: "rgba(0, 0, 0, 0.62)"
  ether-surface-hover: "rgba(0, 0, 0, 0.62)"
  ether-control: "rgba(0, 0, 0, 0.39)"
  ether-control-hover: "rgba(0, 0, 0, 0.51)"
  ether-panel: "rgba(0, 0, 0, 0.47)"
  ether-surface-light: "rgba(0, 0, 0, 0.24)"
  ether-surface-ghost: "rgba(0, 0, 0, 0.12)"
motion:
  ease-smooth: "cubic-bezier(0.23, 1, 0.32, 1)"
  ease-symmetric: "cubic-bezier(0.45, 0, 0.25, 1)"
  ease-glide: "cubic-bezier(0.4, 0, 0, 1)"
  micro: "300ms-420ms"
  route: "620ms"
  menu-popover: "480ms-620ms"
  cinematic-layout: "950ms-1200ms"
  ether: "1100ms-1200ms"
  zen-halo-cycle: "7000ms"
  zen-exit-hint-idle: "3900ms"
interaction:
  cursor:
    mode: "four-anchor-svg"
    asset: "/cursors/starweaver-cursor.svg"
    action-asset: "/cursors/starweaver-cursor.svg"
    press-asset: "/cursors/starweaver-cursor-press.svg"
    text-asset: "/cursors/starweaver-cursor-text.svg"
    size: "32x32"
    hotspot: "6 6"
    text-hotspot: "16 16"
    anchor-points: "A(6.2,6.3), B(26.5,16.2), C(16.3,18.1), D(11.2,26.7)"
    corner-radius: "A/B/D 2.1, C 3.15"
    fill: "#05070b"
    stroke: "#f7f5ef"
    stroke-width: "2.4"
    default: "custom, auto fallback"
    interactive: "custom, pointer fallback"
    text-inputs: "text"
    disabled: "not-allowed"
components:
  button-primary:
    backgroundColor: "transparent"
    textColor: "{colors.gold}"
    border: "1px solid rgba(255, 231, 146, 0.3)"
    rounded: "{rounded.pill}"
    padding: "12px 32px"
  button-primary-hover:
    backgroundColor: "rgba(255, 231, 146, 0.08)"
    border: "1px solid rgba(255, 231, 146, 0.5)"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    border: "1px solid rgba(255, 255, 255, 0.08)"
    rounded: "{rounded.pill}"
    padding: "8px 20px"
  button-ghost-hover:
    backgroundColor: "rgba(255, 255, 255, 0.05)"
    border: "1px solid rgba(255, 255, 255, 0.15)"
    textColor: "{colors.primary-text}"
  glass-card:
    backgroundColor: "rgba(0, 0, 0, 0.39)"
    textColor: "{colors.primary-text}"
    rounded: "{rounded.card}"
    padding: "24px"
  glass-card-hover:
    backgroundColor: "rgba(0, 0, 0, 0.46)"
    textColor: "{colors.primary-text}"
    rounded: "{rounded.card}"
    padding: "24px"
  nav-desktop-capsule:
    backgroundColor: "{colors.nav-capsule-bg}"
    textColor: "{colors.muted}"
    rounded: "{rounded.pill}"
    padding: "6px"
  input-focus:
    backgroundColor: "rgba(0, 0, 0, 0.08)"
    textColor: "{colors.primary-text}"
    rounded: "{rounded.button}"
    padding: "20px 24px"
  fab:
    backgroundColor: "transparent"
    textColor: "{colors.gold}"
    border: "1px solid rgba(255, 231, 146, 0.4)"
    rounded: "{rounded.pill}"
    size: "56px"
  fab-hover:
    border: "1px solid rgba(255, 231, 146, 0.7)"
    boxShadow: "0 0 20px rgba(255, 231, 146, 0.15)"
  chip:
    backgroundColor: "rgba(255, 255, 255, 0.03)"
    textColor: "{colors.muted}"
    border: "1px solid rgba(255, 255, 255, 0.06)"
    rounded: "{rounded.pill}"
    padding: "6px 12px"
  chip-selected:
    backgroundColor: "rgba(255, 231, 146, 0.08)"
    textColor: "{colors.gold}"
    border: "1px solid rgba(255, 231, 146, 0.2)"
---

> **Format**: Stitch-compatible machine-readable design system (YAML frontmatter + Markdown).
> **Authority split**: `DESIGN.md` is the human design authority: intent,
> rationale, owner decisions, and named rules. `design/tokens.json` is the
> machine-readable execution contract: exact tokens, structured rule metadata,
> and checkable values. `src/styles/tailwind.css` is the implementation layer.
> Component HTML/CSS snippets inside `design/tokens.json` are reference
> examples only; they cannot override structured tokens or named rules.
> If the two design documents drift, `DESIGN.md` resolves intent and
> `design/tokens.json` must be synced before implementation follows it.
> **Parallel UI/UX boundary**: DESIGN.md authorizes visual and interaction
> polish only. UI/UX sessions may touch presentational routes, components,
> styles, visual assets, and focused tests. They must not change backend
> behavior, CLI contracts, durable data authority, schemas, package/tooling, or
> product capability scope without explicit coordination through the active
> milestone/contract documents. If a design improvement needs new data or a new
> CLI/L2 capability, record it as a requirement instead of implementing a
> backend workaround.

# Design System: Life Index — The Star-Loom

## 0. Design Authority Model

The design system has three layers:

1. `DESIGN.md` defines the visual philosophy, owner decisions, named rules, and
   human-readable rationale.
2. `design/tokens.json` mirrors the enforceable parts as machine-readable
   tokens, thresholds, rule IDs, and metadata. Long HTML/CSS snippets in it are
   non-authoritative examples and may be stale.
3. `src/styles/tailwind.css` implements the tokens. Route/components should use
   semantic classes or CSS variables instead of one-off screenshot tuning.

When doing UI work, cite the relevant named rule or token before changing a
surface. If a change needs a new visual value, update `DESIGN.md` first for
intent, then `design/tokens.json` for the checkable contract.

### Brand Foundation

The retired BIS document has been folded into this design authority. Life Index
is the user's local-first memory weave: not a dashboard for Markdown files, but
a durable digital life archive whose interface carries quiet permanence,
evidence, and emotional weight.

Durable brand principles:

- **Starweaver**: the user is the person weaving life fragments into an
  enduring record.
- **Digital sovereignty**: local, plain-text, long-lived data remains more
  important than any GUI flourish.
- **Whispering Loom**: AI and automation stay quiet, helpful, and optional; they
  should never dominate the user's authorship.
- **Append-respecting memory**: edits and generated material must remain honest
  about source, provenance, and user confirmation.

#### Brand Terminology SSOT（全局命名唯一权威）

| 概念 | 中文规范名 | 英文规范名 | 使用边界（禁止漂移/另造别称） |
| :--- | :--- | :--- | :--- |
| 产品主体 | 人生索引 | `Life Index` | 品牌抬头、页面标题、文档主称 |
| 视觉舞台 | 以太星轨 | `The Star-Loom` | 全局深渊背景、星轨轨道舞台 |
| 人类用户 | 织星者 | `Starweaver` | Hero 欢迎词、时段问候语、光标资产（`starweaver-cursor*.svg`） |
| 宿主智能层 | 星轨 AI+ | `Orbit AI+` | 顶栏触发胶囊、下拉控制台（`OrbitConsole`）、移动端菜单状态行、健康页连接卡与宿主接入指南统一使用；**严禁再使用 `Starweave AI+` / `Star AI+` / `Life Index Mind` 等旧称或别称** |

Implementation values formerly carried by BIS are not independent authority.
Colors, typography, motion, material, and copy behavior in this file and
`design/tokens.json` are the active design contract.

---

## 1. Overview

**Creative North Star: "The Star-Loom (以太星轨)"**

Life Index 的 UI 必须传达一种**"宁静的永恒感"**。这里不是效率工具，而是你的数字遗迹。设计将纪念碑谷的禅意几何与东方文人的书卷气融为一体：大面积深邃虚空、低饱和度、发光的交互点，与讲究留白（计白当黑）、文字呼吸感、纸张与墨的隐喻交织在一起。

系统拒绝 SaaS 工具的工业感，拒绝 AI 产品的廉价霓虹。每一个界面都是最终品质 —— Screenshot is Spreading（截图即传播）。

**Key Characteristics:**
- **Dark-only**: 深渊背景 `#0a0c12`，无浅色模式。暗室观星的物理场景决定了主题。
- **Ether transparency**: 界面元素是悬浮在以太力场中的织线，允许星光穿透。`mix-blend-mode: screen` 仅用于装饰性边框和图标；正文文本使用多层 `text-shadow` 模拟光影穿透，禁止对正文直接使用 screen。
- **Fading borders**: 卡片边框不是均匀的 1px 线条，而是**渐变消隐线条**——四角微亮，向中部逐渐消隐至透明。
- **Restrained & symmetric motion**: 使用分层时长与“单向/成对”双曲线体系：micro/control 交互 `300–420ms`；成对开合、浮层菜单（`480–620ms`）与页面路由淡出/淡入（`620ms`）统一使用**对称缓入缓出** `--ease-symmetric: cubic-bezier(0.45, 0, 0.25, 1)`；**位移类元素**（胶囊滑块 `420ms`、Zen 操作栏上推/下收 `1100ms`）使用**滑行曲线** `--ease-glide: cubic-bezier(0.4, 0, 0, 1)`（缓起步、长缓停、零回弹，双向同速），彻底避免“弹出优雅、收回一闪而逝”的割裂感；单向入场定位使用 `--ease-smooth: cubic-bezier(0.23, 1, 0.32, 1)`。禁止弹簧、弹跳、弹性效果。
- **Triple-voice typography**: 古典衬线体承载神性标题，等宽字体承载秩序与坐标，人文宋体承载情感与叙事。三种声部交织成织卷的韵律。
- **Bilingual hierarchy**: 中文主导，英文作为微型下标点缀（0.625rem，opacity 0.70，uppercase）。
- **Content-max discipline**: 核心交互区严格限制 `800px` 最大宽度并绝对居中，拒绝宽屏下的视线横向游移。
- **Page composition contract**: 页面级布局必须使用相对视口槽位管理，不用截图像素硬调。导航下方留白、标题槽、核心交互槽之间使用 `dvh`/grid/flex slot 表达；核心交互区同时声明 `width: 100%` 与 `max-width: 800px`，避免在不同浏览器或缩放下按内容宽度收缩。

---

## 2. Background & Global Depth Stack

全局视觉纵深严格遵循五层合成堆叠（从底到顶），每层各司其职、永不越界：

| `z-index` | 图层 | 职责与边界 |
|---:|---|---|
| `0` | **StarLoomBackground** | 三层像素居中 `(50%, 50%)` WebP 舞台（`backdrop` + `core` + 双错峰柔光 `ripple`）+ 边缘轻暗角 + Zen `50%` 叠加暗幕 |
| `1` | **GlobalOverlay** | 全局半透明黑幕：Hero 封面页严格 `opacity: 0`（全亮仪式），标准内容页（写入 `/home`、搜索 `/recall`、面板 `/archives` 等）统一 `opacity: 0.90`，长文阅读页（`/journal/*`）进一步收沉至 `0.94` 静默书房态 |
| `2` | **StarDustLayer** | 独立 CSS 合成器星尘层（46–58 颗，青 60% / 金 20% / 珊瑚 20%，62% 自底部中央三分之一暖炉区呈大敞口扇形缓升 + 长 S 风场 + 星光闪烁），位于黑幕之上（不被压暗）、主内容卡片之下（被所有输入框自然遮挡）；进入长文阅读页时以 `data-reading-calm="true"` 淡隐至 `0.06` 并原地暂停，避免阅读分心与移动端耗电 |
| `10` | **`<main>` 内容层** | 所有页面、玻璃卡片、编辑器、搜索与面板控件；自然遮挡星尘粒子 |
| `100` | **TopNavBar / 浮层菜单** | 顶栏天际线与移动端定宽菜单、控制台浮层 |

### StarLoomBackground 资产与坐标规范
1. **共享 16:9 cover 坐标舞台 `.starloom-stage`**（`width: max(100vw, calc(100dvh * 16 / 9))`、`height: max(100dvh, calc(100vw * 9 / 16))`，纯粹 `left: 50%; top: 50%; transform: translate(-50%, -50%)`）：
   - `/bg/starloom-backdrop.webp`（1920x1080，深青星轨 + 透明花瓣，笑脸圆心在像素层已精确居中于 `(50.00%, 50.00%)`）
   - `/bg/starloom-core.webp`（740x740 @2x DPR，带 3–4 圈柔亮轮廓线的金色核心，像素圆心 `(50.00%, 50.00%)`，宽 `19.27%`，与 `3.5s` 涟漪节拍同步轻呼吸）
   - `/bg/starloom-ripple.webp`（1024x1024，雾状暖琥珀双环涟漪，圆心 `(50.00%, 50.00%)`，宽 `56%`，`scale 0.34 -> 1.0` 永不超采样放大，双环错峰 `-3.5s`）
2. **冻结与 0 Paint/s 预算**：所有背景与星尘动效严格仅动画 `transform` + `opacity`（稳态 0 Paint/s、核显 GPU 占用可控在 20%–30% 内）。`StarLoomBackground` 与 `StarDustLayer` 均在 `document.hidden || prefers-reduced-motion: reduce` 时以 `data-motion="off"` 冻结；禅思态（Zen，`data-zen="true"`）在全套背景舞台之上再叠加一层 `50%` 黑色暗幕（与全局 `0.80` 黑幕叠加），仅通过 `animation-play-state: paused` 原地暂停笑脸核心呼吸，双环柔光涟漪与星尘持续无中断运行（进出 Zen 均不重启动画），与 Zen 输入框 7s 外光晕自然呼吸互动。禁止重新引入 `<video>` 或 JS `requestAnimationFrame` Canvas 粒子。

### Named Rules

**The Pixel-Centered Concentricity Rule.** 〔advisory〕多图层同心视觉资产（`backdrop` / `core` / `ripple`）必须在**图片像素层面**统一对齐圆心到严格 `(50.00%, 50.00%)`，CSS 统一使用纯粹 `left: 50%; top: 50%; transform: translate(-50%, -50%)`。严禁依赖偏移百分比（如 `48.39%`）在超大舞台上做 CSS 补偿，否则在高竖屏手机上会放大出肉眼可见的错心偏移。

**The Global Depth Stack Rule.** 〔advisory〕全局层级严格锁定 `StarLoomBackground(0) < GlobalOverlay(1) < StarDustLayer(2) < <main>(10) < TopNavBar(100)`。星尘粒子不得被内容暗幕压暗，也不得漂浮到任何输入框或卡片之上。

**The Star-Loom Background Rule.** 〔advisory〕背景由 3 层像素居中 WebP 资产（backdrop / core / ripple）共享一个 16:9 cover 坐标舞台构成，辅以独立纯 CSS 合成器星尘层 `StarDustLayer`。禁止重新引入 `<video>` 或 JS Canvas 粒子循环；任何新背景层都必须加入现有共享坐标舞台，而不是另起独立坐标系统。

**The Background Motion Budget Rule.** 〔advisory〕背景运动是氛围而不是主角。所有持续装饰动画（核心微呼吸、双环柔光涟漪、合成器星尘）严格仅动画 `transform` + `opacity`，稳态保持 0 Paint/s。`document.hidden` / `prefers-reduced-motion: reduce` 冻结全部背景舞台与星尘；Zen dimmed 下仅以 `animation-play-state: paused` 原地暂停核心微呼吸（零重启），保留双环涟漪与星尘持续呼吸互动。

**The Compositor Motion Rule.** 〔advisory〕所有 `@keyframes` 只允许动画 `transform`、`opacity`、`background-position`；禁止在 `@keyframes` 中动画化 `box-shadow`、`border-color`、`filter`；禁止 `transition: all`（必须枚举显式属性）。发光效果使用"预绘制静态 box-shadow 光晕层 + 只动画 opacity"的 `.zen-glow-layer` 模式实现。装饰性动画必须用 `@media (prefers-reduced-motion: no-preference)` 选择性加入，不得使用 `animation-duration: 0.01ms` 全局覆盖式 hack 作为唯一防线。本规则由 `src/test/compositor-motion-contract.test.ts` 机器强制执行。

**The Flush Compositor Halo Rule.** 〔advisory〕禅思模式等卡片外发光层（`.zen-glow-layer`）严禁做 `scale()` 缩放动画（放大会使阴影内切边脱离卡片圆角形成双层脱框假边）；必须内收 `inset: 1px`、搭配负扩散半径（`-2px`），用双层预绘伪元素纯 `opacity` 在沉稳的 `7s` 周期内温和呼吸（内光 `0.40 ↔ 0.78`、外漫光 `0.22 ↔ 0.72`），不抢写作注意力。

---

## 3. Colors

调色板以深渊为底，三颗 celestial glow 为情绪锚点。

### Primary
- **Amber Gold (琥珀金)** (`#ffe792`): 主交互色。象征星光、编织的线与永恒的标记。用于主按钮边框、激活状态、保存仪式的光晕。在深色背景上极稀有 —— 其稀缺性是设计意图的一部分。

### Secondary
- **Cyan (空灵青)** (`#85fff2`): 思考与探索。用于统计数值、数据可视化、搜索高亮、思考类标签。如同星轨中的冷色光年。

### Tertiary
- **Coral (珊瑚粉)** (`#ffb4a6`): 关系与温度。用于情绪标签、健康统计、温馨提示。如同织卷中带有体温的丝线。

### Neutral
- **The Void (深渊)** (`#0a0c12`): 全局背景。以太虚空的底色。
- **Primary Text (主文本)** (`#e8eaf0`): headings、正文、关键信息。
- **Muted (次文本)** (`#8a8f9c`): 标签、辅助说明、占位符。通过 WCAG AA 对比度测试。
- **Secondary (辅助灰)** (`#818695`): 更弱一级的辅助信息、禁用态暗示。

### Semantic Roles
- **Lavender** (`#C4B6FE`): 图表辅助色，用于话题分布等数据可视化。
- **Amber** (`#F9873E`): 图表辅助色，用于统计数据高亮。

### Named Rules
**The One Gold Rule.** 〔advisory〕琥珀金在任意屏幕上使用面积 ≤10%。它的稀有性才是其价值。如果某个界面看起来"很金"，说明用多了。

**The Void-First Rule.** 〔advisory〕背景永远是深渊。任何试图用浅色卡片或亮色底来"提亮"的设计都是对该系统的背叛。

**The Light-Penetration Rule.** 〔advisory〕界面元素必须允许背景星光穿透。`mix-blend-mode: screen` 用于装饰性边框和图标，允许星光自然照亮边缘。但**正文文本不得使用 screen**——在背景的明亮星尘区域会导致对比度灾难性丢失。正文文本使用多层 `text-shadow` 模拟星光穿透感（`0 0 40px rgba(0,0,0,0.9), 0 0 80px rgba(0,0,0,0.6)`），既保证可读性又保留光影质感。

---

## 4. Typography

**三重声部字体系统 (The Triple-Voice Type System)**

为了在界面中建立静谧、空灵的视觉层级，Life Index 引入了三种字体角色。它们如同织机上的不同线轴，各司其职，交织成韵律。

| 声部 (Voice) | 字体家族 | 适用场景 | 气质 |
|:---|:---|:---|:---|
| **神性声部 (Divine)** | Cinzel / Noto Serif SC | LOGO、核心标题、仪式性文案 | 石碑雕刻、古雅织机、羽毛笔呼吸感 |
| **秩序声部 (Order)** | Geist Mono / JetBrains Mono | 坐标、时间戳、菜单项、标签 | 织机经纬刻度、精准、不妥协 |
| **叙事声部 (Narrative)** | Noto Serif SC | 正文、编辑器内容、情感文案 | 手写体温润、凡人心跳的温度 |

### Hierarchy

- **Logo** (400, `clamp(1.5rem, 4vw, 2rem)`, 1.2, letter-spacing 0.15em, uppercase):
  - `Life Index`（primary 色）+ `|`（muted，50% 透明度）+ `人生索引`（gold 色）—— Cinzel 古典衬线体
  - 左侧搭配 **Brand Orb（品牌轨道）**：22px 金色圆环 + 10px 中心金点 + 外层呼吸光环
  - 中英混排基线补偿：中文部分 `transform: translateY(-1px)` 抵消 Cinzel 与 Noto Serif SC 的基线差

- **Display** (400, `clamp(1.75rem, 5vw, 2.25rem)`, 1.3, letter-spacing 0.08em):
  - 页面主标题、欢迎词。使用古典衬线体（Cinzel / Noto Serif SC）。
  - 衬线体赋予标题"织卷扉页"的神圣感。

- **Headline** (400, 1.25rem, 1.4, letter-spacing 0.04em):
  - 卡片标题、section headers。使用秩序声部（等宽体）。
  - 如织机上的章节标记，克制而有序。

- **Body** (400, 1.0625rem, 1.8):
  - 正文、编辑器内容。使用叙事声部（人文宋体）。
  - 最大行宽限制在 65–75ch。在冷色调星轨背景中流淌出凡人心跳的温度。

- **Label** (500, 0.75rem, 1, letter-spacing 0.08em, uppercase):
  - 导航标签、按钮文字、元数据。使用秩序声部（等宽体）。
  - 导航中的英文 subscript 保持 `opacity-70`（高可读弱态），字号降至 0.625rem。

- **Caption / Telemetry** (400, 0.6875rem, 1.5, letter-spacing 0.1em, uppercase):
  - 日期、坐标、统计标签。使用秩序声部（等宽体）。
  - 极其克制的亮度呈现，如织机上的经纬刻度。

### Named Rules
**The Single Title Rule.** 〔advisory〕页面标题只用当前界面语言说一次，上下都不附带另一种语言的译文，把纵向空间留给内容。只约束页面标题：分区小标签、输入框提示、徽章、顶部导航（中文在前、英文下标 0.625rem）与星轨面板浮层保留双语。

**The Fixed Page Incantation Rule.** 〔advisory〕写入、搜索、面板三大主页面使用固定标题，而不是每个 route 临时写一套：搜索页“穿梭至某个时空坐标...”（Warp to a space-time coordinate），面板页“星图面板”（Constellation Panel），写入页为 Starweaver 时辰问候。只显示当前语言，切换语言时整句替换。

**The Voice-Layering Rule.** 〔advisory〕同一界面中，声部不得混作一团。Brand voice 负责锚定（品牌/标题），Control voice 负责动作（按钮/导航/筛选/表单），Narrative voice 负责内容（正文/写作），Order voice 只负责坐标、数值、诊断与 kicker。

**The Field Placeholder Voice Rule.** 〔advisory〕功能性输入框的 placeholder（搜索、智能检索、元数据、导入路径等）不是导航/按钮 Control voice，也不是 Order label。它应向写入页日志输入框的叙事提示靠近：使用 Narrative voice（`var(--font-narrative)`）、`--text-field-placeholder`、italic、normal letter spacing、no uppercase；placeholder 颜色保持 `var(--color-secondary)`。已输入值、字段标签和操作按钮仍保留各自声部。

**The Field Placeholder Scale Rule.** 〔advisory〕功能性 placeholder 不按页面逐个截图调参，统一消费 `--text-field-placeholder`。该 token 的最大值不得超过页面标题最小字号（`--text-page-title` 下限）的 80%；当前上限为 `0.9375rem`，低于 `1.25rem * 0.8 = 1rem`，保证 placeholder 永远退居页面标题之后。

**The Page Rhythm Rule.** 〔advisory〕页面标题、核心交互区必须共用页面级节奏。Route 不应在组件内部用孤立 `mt/mb` 或截图像素决定垂直位置；用固定语义槽位管理视觉重心。写入页欢迎词属于编辑器 preface，不是 hero/display title，字号不得超过 Headline 层级。

**The Design Contract Rule.** 〔enforced: design-sync〕`DESIGN.md` 决定视觉意图和规则优先级；`design/tokens.json` 记录可执行 token、阈值与 rule metadata；`src/styles/tailwind.css` 负责实现。`tokens.json` 中的 component HTML/CSS snippet 只是参考示例，不得覆盖 token 和 named rules。任何 UI 修改如引入新数值，必须同步这两层设计文档或明确说明未触及 token。

**The Visual Geometry Protocol.** 〔enforced: design-lint/no-arbitrary-geometry〕关键页面几何必须通过命名 token 与语义 class 管理，而不是在 TSX 中散落 arbitrary `px/vh` 调参。导航占位使用 `--layout-nav-clearance`，Hero 可见高度使用 `--layout-hero-height`，Hero 欢迎词/底部提示分别使用 `--hero-welcome-top-slot` 与 `--hero-prompt-bottom-slot`，写入框与抽屉使用 `--write-editor-min-height` 与 `--write-drawer-gap`。如需调整视觉重心，先改协议 token，再做跨宽屏/窄屏验证。

---

## 5. Elevation

系统不使用传统 Material Design 的阴影层级，也不使用厚重的玻璃材质。**深度通过"以太力场"本身传达**，由七层黑底透明度体系（The Ether Surface Hierarchy）管理：

1. **Ether Surface (`rgba(0, 0, 0, 0.62)` — Translucent Write/Input)**：写作编辑器、搜索输入框等核心聚焦面片的默认底色，与全站统一的 `0.90` 全局黑幕及禅思态 `0.50` 叠加暗幕协同，既保留星织背景微透呼吸感，又让输入区底色清晰沉稳，进入禅思模式后再压暗一层形成沉浸专注感（内部 `<textarea>` 始终保持透明，禁止叠加二层暗底）。
2. **Ether Surface Hover (`rgba(0, 0, 0, 0.62)`)**：保持稳定透光底色，悬停反馈由暖金微光与边界亮度承担。
3. **Ether Control (`rgba(0, 0, 0, 0.39)` — Medium)**：次级按钮、控件、操作面片的底色。
4. **Ether Control Hover (`rgba(0, 0, 0, 0.51)`)**：Medium 态的悬停加深。
5. **Ether Panel (`rgba(0, 0, 0, 0.47)`)**：展开面板、选项卡片、下拉容器的底色。
6. **Luminous Slab (`rgba(0, 0, 0, 0.40)` — `--color-slab-surface`)**：面板与叙事展示区**唯一允许使用的整装圆角星室/星仪底色**（`--radius-slab: 28px`），配 `135deg` 左上角暖金渐变消隐边框 + 左上角微弱径向星光，在暖金星核正上方兼顾通透光影与正文清晰可读性，并允许在一张整卡内通过 `1px` 细线与行距合包多个关联模块。
7. **Ether Surface Light (`rgba(0, 0, 0, 0.24)` — Light)**：导航胶囊、标签栏、悬浮导航的轻薄底色。
8. **Ether Surface Ghost (`rgba(0, 0, 0, 0.12)` — Ghost)**：输入框、标签、幽灵按钮的最小存在感底色。

在此基础上，辅以**封闭材质层级（Surface Hierarchy）**、渐变消隐边框与星光穿透：

- **L0 留白（`open`）**：无底色、无边框、无圆角，直接悬浮在星织背景上（如罗马数字 Band 抬头、页面落款）。
- **L1 界栏（`ruled`）**：仅使用 `1px` 极淡细线（`--color-hairline: rgba(255, 255, 255, 0.085)`）与点状目录导引线组织信息，无底色、无圆角（如 4 指标十字界栏、3 列高频目录榜、星轨工坊陈列、档案馆版记）。静态界栏零悬光；可交互陈列仅亮顶部一道暖金渐变细线 + 标题变金（`420ms --ease-symmetric`，零位移）。
- **L2 整装星室 / 星仪（`slab`）**：全页唯一圆角容器（`28px` 圆角 + `0.40` 通透底 + `135deg` 左上角暖金渐变微光边）。按交互意图严格区分三态：
  - `intent="stage"`（叙事/内置控件舞台，如「那年今日 + 夜间摘要」二合一星室、双栏月历）：外框**永远静态不发光**，交互反馈交由内部按钮/日期格局部承担；
  - `intent="compartments"`（多格整卡工作台，如三合一档案工作台）：多模块合装于同一张圆角星室内，宽屏竖细线、窄屏横细线分隔；悬停单个格位时，仅该格亮起左上角柔和暖金洗光 + 顶边细金线 + 标题与箭头变金（`420ms` 对称渐入渐出，绝不框套框）；
  - `intent="leaf"`（目录页单槽整卡，如 `/studio` 全景目录）：原生 `<Link>` 整卡，享 `420ms` 左上角暖金微光与等价 `:focus-visible`。
- **星光穿透（仅装饰）**：装饰性边框和图标可使用 `mix-blend-mode: screen` 让星光自然照亮边缘。正文文本使用 `text-shadow` 多层阴影模拟光影穿透，禁止对正文直接使用 screen。

### Border Vocabulary
- **Luminous Slab Border**: `135deg` 左上角暖金渐变消隐边（左上 `rgba(255,231,146,0.26)` → 渐隐至透明 → 右下 `rgba(255,255,255,0.09)`），底色 `var(--color-slab-surface)`（`0.40`），圆角 `var(--radius-slab)`（`28px`）。
- **Ether Card Rest（编辑/输入类独立卡片）**: 上下渐变消隐边框（`rgba(255,255,255,0.18)`，中部消隐），底色 `var(--color-ether-surface)`（`0.62`），圆角 `24px`。无内阴影、无 inset highlight。
- **The Balanced Row Rule（同行平分规则）**: 同行并列展示的展陈/工作台/卡片网格（`.li-exhibits`、`.li-facets`、`.li-colophon`、`.li-auto-grid`）在宽屏下统一使用 `repeat(auto-fit, minmax(...))`，当实际条目数少于最大列数时自动平分剩余横向空间，禁止在右侧留下空轨道。
- **Interactive Hover**: 仅真正可点击的目标（`leaf` / `compartments` 单格 / `ruled` 可交互陈列）允许 `420ms --ease-symmetric` 暖金亮显与等价 `:focus-visible`；**禁止非交互静态卡片发光，禁止任何位移上浮或箭头右移**。
- **Zen Glow**: `box-shadow: 0 0 40px rgba(255,231,146,0.1), inset 0 0 20px rgba(255,231,146,0.05)` —— 更柔和、更弥散的金色光晕，象征"灵光正在汇聚"。
- **Save Condensation**: `box-shadow: 0 0 60px rgba(255,231,146,0.25)` —— 保存瞬间的爆发式金色光辉，随后文字如星屑向中心飘移。

### Named Rules
**The Surface Hierarchy & Interaction Intent Rule（「同形必同感，异感必异形」）. ** 〔enforced: design-lint/no-legacy-glasscard-in-surfaces + surface-rhythm-contract〕统一的不是“全页套同款黑盒”，而是材质语法与交互语义。面板及已迁移页面禁止直接 import 原始 `GlassCard` 或使用 `hoverable={boolean}` 开关，必须通过强类型 `<Surface>` 原语（`<Band>` / `<RuledGrid>` / `<Slab intent="stage|compartments|leaf">`）声明语义层级：静态读数与列表必须退回 `open` / `ruled` 裸露或细线排布，严禁给不可点击区域施加暖金悬光；所有整卡/陈列导航必须渲染原生 `<Link>` 而非 `<button>` 套 `div`。

**The Ether Surface Rule.** 〔enforced: design-sync〕所有界面背景透明度必须从 `design/tokens.json` 同步到 `src/styles/tailwind.css`：Heavy（`--color-ether-surface` / `0.55`）、Medium（`--color-ether-control` / `0.39`）、Panel（`--color-ether-panel` / `0.47`）、Luminous Slab（`--color-slab-surface` / `0.40`，`--radius-slab` / `28px`）、Light（`--color-ether-surface-light` / `0.24`）、Ghost（`--color-ether-surface-ghost` / `0.12`）。禁止手写第二套平行透明度或已废弃的白底渐变玻璃系统。

**The No-Blur Rule.** 〔enforced: design-lint/blur-whitelist〕系统拒绝 `backdrop-filter: blur()` 作为默认材质。以太悬浮感通过极薄底色 + 渐变消隐边框 + `mix-blend-mode: screen` 实现。blur 仅用于顶部导航胶囊、桌面星轨下拉控制台与移动端右上角菜单框体等小面积导航场景，半径统一 `9px`（且所有导航弹出浮层统一使用纯中性黑深磨砂底色 `rgba(14,14,15,0.84) → rgba(7,7,8,0.88)`，严禁偏蓝底色）；提问导航行只用 `2px` 的轻微柔化；数据图表的临时 tooltip 可作为可读性例外使用不超过 `8px` 的局部 blur。不得用于大面积卡片、页面遮罩或持久内容面板。

**The No-Heavy-Glass Rule.** 〔advisory〕卡片不再是"厚玻璃"。它们是一片片轻薄的以太薄膜，悬浮在星轨之上。用户应该能透过卡片看到背后运转的星系。

**The Content Readability Overlay Rule.** 〔advisory〕除 Hero Screen 待机首屏外（`opacity: 0`），所有内容界面必须启用全局半透明黑色遮罩层 `GlobalOverlay`（`opacity: 0.80`，位于 `StarLoomBackground(0)` 之上、`StarDustLayer(2)` 与 `<main>(10)` 之下），用于统一压暗背景亮度并提高前景文字可读性。

**The Font Voice Rule.** 〔enforced: design-lint/font-via-var〕品牌文案使用 Brand voice：`Cinzel / Noto Serif SC`；功能按钮、导航、筛选、语言切换和表单控制使用 Control voice：`Plus Jakarta Sans / Noto Sans SC`；长文本与写作正文使用 Narrative voice：`Noto Serif SC`；等宽 Order voice 仅保留给坐标、数值、诊断、kicker 等秩序信息。

---

## 6. Interaction Tiers

界面根据织星者当下的心流状态分为三个密度层级：

1. **星图浏览 (Star Map Browsing)**
   - 信息密度中等。卡片在鼠标悬停时，边框微亮，底色微增。禁止任何位移上浮。
   - 悬停反馈由元素自身的边框亮度与底色变化承担，不在鼠标位置绘制额外光斑或尾迹。
   - 桌面端使用四锚点 Starweaver cursor：`/cursors/starweaver-cursor.svg`，32x32，hotspot `6 6`。形体只由 A/B/C/D 四点闭合：A(6.2,6.3) → B(26.5,16.2) → C(16.3,18.1) → D(11.2,26.7) → A；内部黑色 `#05070b`，白色薄描边 `#f7f5ef` / `2.4`。A/B/D 使用 `2.1` 圆角，C 使用 `3.15` 圆角（大 50%）保留内凹折点。普通区域 fallback 为 `auto`。
   - Cursor 变体沿用同一视觉语言，但必须保持语义克制：可点击元素复用 `/cursors/starweaver-cursor.svg`，由元素自身 hover/active 反馈表达可交互性，fallback 为 `pointer`；按下态使用 `/cursors/starweaver-cursor-press.svg`，轮廓轻微压实、填充暗化到 `#030407`，不使用 cyan 装饰，fallback 为 `pointer`；文本输入使用 `/cursors/starweaver-cursor-text.svg`，hotspot `16 16`，由单一融合轮廓构成清晰 I-beam（`M 12.20 6.25` 起笔，`stroke-width=1.8`），不使用 cyan 中线或重叠药丸，fallback 为 `text`。禁用控件仍保留系统 `not-allowed`。
2. **以太隐退 (The Ether Dissolve)**
   - 当织星者点击输入框时，界面进入"织造心流"：导航与问候语优雅淡出，背景星轨调暗，界面仅留你笔下的这行字。
   - **恒定卡片轮廓（Constant Card Silhouette）**：编辑器卡片在常态、禅思静默、禅思唤出三态下外框高度必须保持 **0px 变化**；底部操作栏（元数据 / 附件 / 保存）驻留在透明无底色的裁切内槽 `.ether-action-tray` 中，通过纯合成器 `translate3d(0, 100% <-> 0)` 在双向同速 `1100ms` `--ease-glide` 节奏下缓缓推出与收起（桌面悬停/移开、手机轻点底部唤起 / 轻点正文区收起）。正文与操作栏共用定高框 `.write-editor-frame`：操作栏收起时，它的占位让给正文，底部只留 `--zen-footer-band`（字数一行、退出提示一行，均右对齐，间隔半行；与卡片左上、右上角标签共用 `.editor-card-label`，字体、字号、字距、颜色一致）；分界线随操作栏同步移动，外框由定高保证不变；触屏设备上分界线一次到位、不做高度动画，避免与软键盘抢布局。
   - **移动端输入法无冲突原则**：移动端禅思态**禁止**与系统软键盘并行动画化布局高度（严禁 `grid-template-rows: 1fr -> 0fr` 搭配 `interactive-widget=resizes-content` 与 Chrome 软键盘抢控布局）；问候语与桌面端一致采用纯 `opacity` 淡隐（`1100ms` `--ease-symmetric`），编辑器高度使用 `lvh` 单位（`min(180px, 22lvh)`）防键盘压扁卡片，并在退出禅思时温和归零残留滚动偏移，杜绝问候语叠压顶部导航栏。
   - **键盘不遮挡原则**：页面锁定在屏幕上，浏览器无法自行上推，因此由 `useKeyboardClearance` 统一处理：键盘弹出时在底部腾出等高滚动空间，把整张卡片（`data-keyboard-frame`）平滑移到键盘上方 `12px`，不得顶进顶栏；卡片放不下时只保证当前输入框可见。收起时先滑回原位再收走空间，卡片高度始终不变。组件不得各自监听键盘。
   - 编辑器边缘仅保留一环内收 `1px`、周期 `7s` 的沉稳金色呼吸光晕，象征"灵光正在汇聚"。

3. **星尘凝聚 (The Condensation of Stars)**
   - 完成记录的一瞬间，文字如星屑般向中心恒星核飘移。
   - 高爆发、短时长 (≤1.5s) 的"星尘凝聚"动效。这代表你刚刚写下的低语，已经凝聚成了一颗不灭的星星，落入它在星轨中该有的位置。
   - 随后界面 gently 恢复，如同一颗新星稳定运转后，星轨重新归于平静。

### Named Rules
**The Starweaver Cursor Rule.** 〔advisory〕Cursor 体验使用静态 CSS cursor 资产，不使用 DOM 跟随式假光标、持续 `pointermove`、粒子或滤镜动画。默认和可点击资产必须遵守四锚点轮廓：A/B/C/D 依次连成封闭图形，黑色填充、白色薄描边；A/B/D 为同半径圆滑转角，C 为 1.5 倍半径圆滑内凹转角。实现只在 `(pointer: fine)` 启用；普通区域 fallback 为 `auto`，按钮、链接和可点击区域 fallback 为 `pointer`，按下态使用同轮廓压实变体，文本输入、日期输入和可编辑区域使用同风格 I-beam 变体并 fallback 为 `text`，禁用控件保留 `not-allowed`。可点击态复用默认箭头，不引入额外图标或点状装饰；按下态不得使用 cyan 装饰；文本态必须是一眼读作 I-beam 的单一融合轮廓，不能由重叠药丸或分离矩形拼成。

---

## 7. Components

### Buttons
- **Shape:** Pill (`rounded-full`, 100px radius)。所有主要操作按钮均为胶囊形。
- **Primary (Cast to Sea / 执笔):** 透明背景，金色文字 (`#ffe792`)，1px 金色边框（透明度 0.3）。font-family 使用 Control voice（`Plus Jakarta Sans / Noto Sans SC`），0.75rem，letter-spacing 0.08em，uppercase。Hover 时背景微亮至 `rgba(255,231,146,0.08)`，边框亮度提升至 0.5。配合微型纸飞机/小梭子图标，象征"将思绪织入星轨"。按钮本身也是半透明的以太薄膜。
- **Save Ritual:** 保存瞬间触发 1.2s 金色边框流光动画 + 内容收缩 (`scale(0.98)`)，仪式感十足。
- **Ghost / Secondary:** 透明背景，Muted 色文字，1px 白色边框（透明度 0.08）。font-family 使用 Control voice，0.75rem。用于次级操作和筛选标签。Hover 时背景微亮至 `rgba(255,255,255,0.05)`，边框亮度提升至 0.15。

### Chips / Tags
- **Style:** Pill shape，`bg-white/5`，`border: 1px solid rgba(255,255,255,0.08)`，Muted 色文字。交互型 chip 使用 Control voice，0.75rem；非交互坐标标签可使用 Order voice。
- **Selected:** `bg-[var(--color-gold)]/10`，金色文字，金色边框（透明度 0.2）。
- **Topic Chips:** 按主题映射颜色（工事→金、求知→青、养生→珊瑚等）。

### Cards / Containers — Ether Interface
- **Corner Style:** 24px radius (`rounded-3xl`)。甚至更大，赋予柔软包裹感。
- **Background:** `var(--color-ether-surface)` (`rgba(0, 0, 0, 0.39)`) —— Heavy 层级，确保背景星轨仍能穿透，但卡片/输入框可读性优先。在纯 void 场景可降至 Ghost 或 Light 层级。
- **Border:** 渐变消隐线条。四角 `rgba(255,255,255,0.12)`，向中部线性渐变至 `transparent`。
- **No Inset Highlight:** 不再使用 1px 内发光线（这会制造物理厚度感，与以太悬浮概念冲突）。
- **Internal Padding:** `24px` (`p-6`) 起步，重要卡片可到 `32px` (`p-8`)。
- **Hover:** 边框四角亮度微增至金色 (`rgba(255,231,146,0.15)`)，底色微增至 `var(--color-ether-surface-hover)` (`rgba(0,0,0,0.46)`)。禁止位移上浮。

### Inputs / Fields
- **Style:** 与 Ether Card 相同的极薄底色 + 渐变消隐边框。无底部 stroke-only 样式。
- **Focus:** 边框四角变为金色（`rgba(255,231,146,0.35)`），叠加 `0 0 30px rgba(255,231,146,0.1)` 外发光。`transition: border-color 0.3s ease, box-shadow 0.3s ease`。
- **Field Placeholder:** 搜索、智能检索、元数据、导入路径等功能性 placeholder 使用 Field Placeholder voice：Narrative font、`--text-field-placeholder`、italic、normal tracking、no uppercase，并保持 `var(--color-secondary)` 的低声量；尺寸由 Field Placeholder Scale Rule 统一约束，不允许 route 级单独放大。
- **Ether Dissolve:** 编辑器容器进入 `zen-bottle` 状态，4s 呼吸金色光晕动画，边框色在 `rgba(255,231,146,0.3)` 与 `0.6` 之间循环。
- **Search Hover:** 搜索输入框不得上浮；hover 只允许轻微底色、边框或文字亮度变化。
- **Search Date Options:** 搜索页不使用一排常驻 chips。日期筛选放入可展开的 Ether option card，提供起始/结束日期输入，并沿用秩序声部 label 与轻薄玻璃边框。

### Navigation
- **Desktop (TopNavBar / 天际线):**
  - 左侧：**Brand Orb** + `Life Index | 人生索引`（Cinzel，神性声部）。Orb 含 6s 周期呼吸动画。
  - 背景遮罩：`linear-gradient(180deg, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0.72) 46%, rgba(0,0,0,0.34) 78%, transparent 100%)` —— 通过 `.top-nav::before`（`inset: 0 0 -1rem 0; pointer-events: none`）柔和向下延展 `1rem` 羽化裙边；顶部 `0.9` / 中上 `0.72` / 中下 `0.34` / 底部 `0` 既稳妥压暗滚入品牌字下方的正文，又不闷黑，并在页面首行主标题之前完全消隐。
  - 菜单项使用 Control voice，胶囊容器使用 Light 层级 `var(--color-ether-surface-light)` (`rgba(0,0,0,0.16)`) + `backdrop-filter: blur(9px) saturate(140%)`，以轻磨砂玻璃而非实体底色成立。
  - 激活项为金色文字 + **M1 星轨光束滑槽（Luminous Beam Track）**：纯扁平微光琥珀金平面槽（无液态玻璃折射）搭配滑动途中无弹簧速度拉伸形变（`420ms --ease-glide`）与底部 `2px` 聚焦金色游标光丝（参考 Motion Prompt `#060` 基准）；右侧 `星轨 AI+ / Orbit AI+` 胶囊按英文宽度锁定固定宽度（`144px`）且状态指示灯预留恒定 `h-1.5 w-1.5 shrink-0` 占位槽（离线 `opacity-0`、自检/在线平滑淡显），无论切语言还是切连接态，顶栏导航胶囊均 **0px 横向跳动**。
  - **Desktop Orbit AI+ Console (星轨 AI+ 下拉控制台):** 与窄屏菜单共用纯中性黑深磨砂底色（`--color-nav-mobile-dropdown-bg`，零蓝偏、`0.84–0.88` alpha）+ `backdrop-filter: blur(9px) saturate(140%)`，宽屏固定 `388px` 保证英文标题（`Orbit AI+`）与状态徽章（`OFFLINE`）单行不折、中英切换高度不变，底部问候语与页面同源随本地时段动态切换。
- **Mobile TopNav:** 窄屏顶部保留 Brand Orb + `Life Index | 人生索引` + 右侧菜单按钮，但品牌组使用 `nav-logo-mobile`，Orb 约 24px，整体视觉面积较桌面导航缩小约三分之一，并与 40px 菜单按钮在同一视觉中线对齐。窄屏页面标题到 header 的首个节奏槽使用 `page-top-mobile`，避免标题被推得过低。
- **导航三项的语言顺序:** 写入 / 搜索 / 面板在顶栏与窄屏菜单中一律中文在前、英文下标在后，不随界面语言对调；其余文案按界面语言显示。
- **Mobile Menu (右上角下拉):** 菜单项、英文副标、语言切换按钮必须统一使用 Control voice（`var(--font-control)`）、`0.08em` tracking 和项目导航层级字号；不能退回浏览器默认字体。弹出框体使用固定英文适配宽度（`284px`，切换中英 **0px 宽跳**）+ 纯中性黑深磨砂底（`0.84–0.88` alpha，零蓝偏）+ `backdrop-filter: blur(9px) saturate(140%)`，开合采用对称舒缓动效（`550–620ms`），点击外部关闭监听必须排除触发按钮本身避免二次点击闪收重开。
- **Concentric Segmented Toggles & Fluid Card Headers:** 嵌套圆角控件必须**同心匹配曲率**（外层 `rounded-full` 胶囊内必须配 `rounded-full` 子项，禁止方圆角顶破外框），中英切换等分段按钮必须**严格等宽**（如双项同宽 `w-9 h-7`）；窄屏卡片顶栏标签（如 `NEW THREAD / 新织线` 与 `记碎片 / FRAGMENT`）必须共用流体 `clamp()` 字号与 `whitespace-nowrap`，绝不在 360px 手机上折成两行。
- **Hero Screen Scroll Lock:** Hero Screen 是首屏待机场景，宽屏和窄屏都必须锁定页面滚动；未进入写入 surface 前，不允许隐藏的写入内容撑出可滚动文档高度。
- **Write Drawer Proximity:** 写入页元数据/附件抽屉属于同一 `800px` workbench，应贴着编辑器下方展开，只保留一个短节奏间距；不得被页面级 `min-height` 或 viewport slot 推到屏幕下方。
- **Mobile (BottomNavBar / 星轨栏):** 当前生产路由未渲染底部导航；如未来重新启用，必须使用顶部导航同一 `9px` nav blur token、极薄底色和 `min-h-[44px]` 触控目标。激活指示器为金色小横条 + `layoutId` 动画切换。
- **FAB (执笔 / Weave):** 右下角固定，`w-14 h-14`，透明圆形，金色边框（透明度 0.4），深色图标。Hover 时边框 glow 增强，中心出现微弱的星尘漩涡动画。

### Brand Orb（品牌轨道）
- **结构**：桌面导航 32px 容器，绝对定位居中。中心 10px 金色圆点（`box-shadow: 0 0 12px rgba(201,176,127,0.6)`）+ 22px 外环（`border: 1.5px solid rgba(201,176,127,0.25)`）+ 外层呼吸光环（`animation: orbBreathe 6s ease-in-out infinite`）。窄屏导航使用 24px / 7px / 16px / 21px 的紧凑比例。
- **动画**：`0%,100% { opacity: 0.3; transform: scale(1); }` → `50% { opacity: 0.7; transform: scale(1.08); }`

### Media Viewer（大图查看器）
- **Surface:** 照片是唯一的面。纯黑不透明底，照片直角、不裁边；禁止使用胶囊按钮或圆形底托。
- **Edges:** 张数与关闭悬于上沿，可覆盖照片，只靠暗色描影保证可读；张数、胶片条对齐左缘，关闭、操作文字对齐右缘。
- **Voices:** 张数用 Brand voice（当前张大、总数小）；操作用 Control voice 纯文字，单词或两字为限；照片参数的数值用 Order voice。
- **Affordance:** 文字操作使用小方框加小字：`1.5px` 实线、`2px` 圆角、透明底、`--text-label`，框与字同色。不加图标、不加底色；键盘聚焦时框内微亮，不得在框外再套一圈。点击热区向外扩展，不放大方框。
- **Photo caption & Zoom:** 照片打开时先由缓存缩略图零黑闪兜底并平滑淡入主图；桌面端支持 `1×–3×` 滚轮/双击/按钮缩放与边界钳位拖拽，并常驻显示 `预览图 / 原图` 与像素分辨率读数。开启 `EXIF` 时以底部半透明暗色渐变浮层（`linear-gradient(to top, rgba(0, 0, 0, 0.86) 0%, rgba(0, 0, 0, 0.62) 68%, rgba(0, 0, 0, 0) 100%)`）叠印在照片舞台下沿（不占用独立高度、照片切换零跳动，以 `420ms` `--ease-symmetric` 淡入淡出）。
- **State:** 开关型操作（`EXIF`、`原图`）开启时框与字一起变金，再点还原；按钮不得消失或移位。到首尾时箭头隐去但保留占位。翻页箭头的命中区在桌面端覆盖舞台 `60%` 高度（`min-height: 10rem`）、移动端 `45%` 高度（`min-height: 7.5rem`，视频态收高至 `32%` 以避让底部原生控制条），并伸出舞台边缘一截：偏点击只翻页，到首尾时隐形仍吃掉点击，绝不关闭查看器。
- **Filmstrip:** 其余照片收为窄条，当前张展开，`420ms` `--ease-glide`；总宽恒定。

### Links（链接）
- **Quiet address:** 鼠标停在应用内链接上时，窗口角落不得露出地址；由 `useQuietLinks` 统一处理，组件不必也不得自行处理。右键、Ctrl 点击、新标签页、键盘与拖动必须照常可用。指向外部网站的链接保留地址提示，让人知道会去哪里。

### Conversation Dock（提问导航行）
- **Rule:** 提问气泡的收起与展开只由阅读位置决定：原位越过滚动区上沿即收起，回到上沿以下即归位；手机会停在半个像素上，归位判断留 `1px` 余量。手动滚动、点击、发新提问共用这一条规则，禁止为某个入口另写动画。
- **Surface:** 整行悬浮在回答之上，本身没有底色和边框。回答滑到行下时自己逐渐变透明，到提问框下边线完全消失，背后的星空照常露出；只叠加 `blur(2px)` 的轻微柔化，同样向下渐隐。禁止盖黑底或重磨砂，禁止在导航行下沿硬切文字。飞行中的气泡在这层淡出之上，不得被它遮淡。
- **Jump:** 点击只做一件事：平滑滚到那一轮。它与它之后的提问一起归位，更早的保持收起；读者中途自己滚动时立即让位。
- **Layout:** 位于搜索框下方，自成一行，高 `2.5rem`（窄于 `640px` 时 `2.25rem`）恒定，对话中始终占位。“新对话”为图标加文字、无框，青色 `--color-cyan`，左缘与搜索框内文字对齐；生成回答时隐去但留位。鼠标移入时图标沿箭头方向转满一圈（`900ms` `--ease-glide`），中途移开也转完。
- **Collapsed form:** 宽屏为 `7.5rem` 定宽单行截断；窄于 `640px` 时为 `1.5rem` 圆形节点，只显示提问序号，神性声部、金色，字号与“新对话”相同（`--text-label`）。
- **Overflow:** 不换行，停在最新一个，只在还有内容的一端淡出；最右侧出现金色 `>`，点按向后翻，到头后转向（`560ms` `--ease-glide`），点按回到最早。放得下时不出现。
- **To the end:** 行尾固定一个金色“到底”符号（向下箭头，下方一横），位于 `>` 右侧，在任意位置点按都平滑滚到最底部，沿途提问依次收起；已在底部时淡出但留位。两个符号并排出现，箭头形状、线宽、大小与颜色必须一致。
- **Motion:** 单个气泡 `660ms`、滚动 `600ms`，均为 `--ease-glide`；多个气泡依次错开，合计不超过 `200ms`，整体在 1 秒内完成。可中途折返，不得跳帧。飞行中底色变实，下层文字不得透出，被点的那个在最上层；起落两端与静止样式一致。路线在起飞时一次算好，位移与缩放只用 `transform` 交给合成器，禁止逐帧测量或改宽高、字号；圆角与边线反向补偿，不得变形。气泡在空中时星尘原地暂停，落地后继续。
- **Reduced motion:** 直接到位，不飞行。恢复已有对话时同样直接呈现。

### Memory Fragment（记忆碎片）
- **出现场景**：写入待机状态（hero screen），背景之上。
- **内容**：随机引用历史日志片段，格式 `"引用文本" <span class="memory-date">YYYY.MM</span>`。
- **字体**：叙事声部（Noto Serif SC），0.9375rem；日期戳秩序声部（Geist Mono），0.6875rem。
- **动画**：16s 周期——4s 缓慢浮现（opacity→0.45 + 轻微 translateY 归位）、8s 停留、4s 缓慢溶解（opacity→0 + 轻微上浮）。只允许 opacity + transform，不使用 `filter: blur()` 或动画化 text-shadow。
- **频率**：每 6-9s 生成一个新碎片，随机位置分布，最多同时存在 3-4 个。

**The Memory Fragment Performance Rule.** 〔advisory〕Hero Screen 记忆碎片必须像低声浮现，而不是高成本雾化文字。碎片动画只允许 opacity + transform；禁止 `filter` / `backdrop-filter` / `blur()` 和 animated text-shadow。静态 text-shadow 可保留用于背景可读性，但元素必须用 `will-change: opacity, transform` 与 `contain: layout paint style` 将重绘局部化。

### Hero Screen Incantation（待机欢迎词 · H2 克制时段问候）
- **位置与内容**：顶栏左上角已是 `Life Index | 人生索引` 唯一品牌锚点，封面中心不再重复产品大名，也不再使用“织星者 / Starweaver”称谓；改为**本地日期眉标 + 克制字号（`clamp(1.35rem, 2.6vw, 1.95rem)`、`max-w-lg`、`text-balance`）的四时段简短问候 + 一行本机副标题**，位于亮色星轨核心上方，通过 `--hero-welcome-top-slot` 控制顶部距离，不用截图像素硬编码；窄屏水平边距与字号收在 360px 安全区内。
- **分段仪式入场**：打开首页先呈现 `0.8s` 纯粹星轨呼吸画面，随后日期与时段问候用 `2.2s` 缓缓渐显降落（`3.0s` 落定）；`点击任意处开始记录 / Click anywhere to weave` 在主标题落定前轻柔衔接（`2.55s` 开始淡入，并于 `3.95s` 进入呼吸闪烁）。
- **底部提示**：Click Anywhere 提示保持原有下方槽位，不贴底，通过 `--hero-prompt-bottom-slot` 管理；不要在 TSX 中临时写 `pb-[...]` 或为了视觉平衡擅自上移到背景亮核区域。

### Fixed Write Greeting（固定写入欢迎语）
- **出现场景**：写入 The Core 顶部，编辑器上方。
- **固定文案**："夜幕已降，织星者。星轨已准备好编织你的想法。" / "The night has fallen, Starweaver. The orbits are ready to weave your thoughts."
- **单语显示**：只显示当前界面语言的一句，不附译文。
- **字体**：中英文均使用叙事声部（Noto Serif SC），字号为 Page Title 层级。

### Panel Cards & Orbit Studio（星图面板「星卷疏密」与星轨工坊）
- **四段式终局编排与疏密节奏（方案 C · 星卷疏密）**：面板页（`/archives`）以罗马数字大段号（`I / II / III / IV`）配渐隐水平细线划分四段，**整页仅保留 2 块采用 `135deg` 左上角渐变微光的整装圆角星室（`Slab`）**，其余区块一律退入开放留白或 `1px` 细线界栏，杜绝 18 盒便当式堆砌：
  - **Band I · 此刻脉搏（`Living Brief`）**：无框十字细线界栏 4 指标（宽屏 4 列 / 窄屏 2×2） + **星室 #1（二合一 `Slab intent="stage"`）**合包「那年今日」与「夜间摘要 & 近 7 日节律」（宽屏 7:5 竖细线分隔，窄屏上下横细线分隔）；
  - **Band II · 记忆星图（`Memory Atlas`）**：**星室 #2（`Slab intent="stage"`）**双栏月历热力图（全态绘制日期骨架，数据到达 0px 高度突变） + 无框 3 列书籍目录点状导引线高频榜（`01 工事 ··· 42`） + 无框杂志顶部细线工作台陈列（`RuledExhibit`）合包「时空目录树 / 实体关系图谱 / 历史照片整理台」；
  - **Band III · 星轨工坊（`Orbit Studio`）**：无框 `01 / 02 / 03` 杂志顶部金线陈列（`RuledExhibit`） + 右上无框文字链接 `进入星轨工坊 →` 直达 `/studio` 独立目录页；
  - **Band IV · 档案馆底座（`Vault & System`）**：极轻无框双栏版记（诊断中心 · 宿主与远程配对）+ 居中落款，让页面视觉重量柔和归零。
- **统一模块插槽契约（`OrbitModuleManifest` + `OrbitModuleCard`）**：面板工作台、面板工坊精选与 `/studio` 全景目录共享唯一声明式注册表（`src/features/studio/registry.ts`），并通过必选展示语境（`presentation="compartment" | "exhibit" | "leaf"`）统一内容语义、按位置呈现对应材质形态，全部渲染原生 `<Link>`。
- **单屏蓝图零多余滚动与等宽操作按钮**：单卡片说明/蓝图页使用 `.li-page-shell--viewport-fit` 垂直居中，采用 `<Slab intent="stage">`，内容不超过一屏时严禁出现多余下拉滚动；底部双按钮使用等宽对称栅格（`grid-cols-1 sm:grid-cols-2`），桌面与移动端均严格等宽。
- **全站胶囊滑动原语（`SlidingCapsuleTabs` / `useSlidingIndicator`）**：顶栏导航胶囊、星轨工坊筛选 Tab、诊断中心页签（`DiagnosticCenterLayout`）、搜索双轨 Tab 及中英切换器统一使用容器内局部坐标系测量（`offsetLeft / offsetWidth` + 纯 CSS `transform: translate3d` 与 `width`，`420ms --ease-glide`，零弹簧/弹跳），严禁在 `fixed`/缩放浮层内使用 Framer Motion `layoutId` 防止滑块飞出框外；Tab 内容区切换配对称 `340ms` 淡入淡出。
- **M1 星轨光束滑块（`LiquidPill`）**：上述所有胶囊分段控件共用同一枚扁平游戏感滑块（替代早期液态玻璃折射方案）：纯扁平微光琥珀金底槽（`--pill-tint`）+ 移动途中无弹簧速度拉伸形变（`scaleX(1 -> 1.18 -> 1)`，`420ms --ease-glide`，参考 Motion Prompt `#060`）+ 底部 `2px` 聚焦金色游标光丝。停稳时文字 100% 锐利可读；减少动态效果时不拉伸，直接到位。严禁任何页面另造第二套 Tab 滑块。
- **全站动效应用矩阵（Systematic Motion Matrix — 同类触点唯一原语）**：所有动效必须按交互语义归口到唯一共享原语，严禁在个别页面零散特调导致跨页割裂或体验矛盾：

  | 交互语义类别 | 唯一共享原语（SSOT） | 全站统一覆盖触点 |
  | :--- | :--- | :--- |
  | **分段 / 胶囊切换** | `LiquidPill`（`.star-beam-pill`，参考 `#060`） | `TopNavBar`、`SlidingCapsuleTabs`（`OrbitStudio`、`DiagnosticCenterLayout` 诊断中心页签）、`Recall`（双轨 Tab）、`OrbitConsole`（中/EN）、`MobileMenu`（中/EN） |
  | **骨架加载微光** | `.li-skeleton-shimmer`（参考 `#069`） | **仅用于已知固定几何槽位**（如 `MonthlyHeatmap` 31 格日历骨架，保住格高不跳变）；**严禁用于路由 `<Suspense>`**（避免切页先闪灰条再与 `CelestialLoader` 抢镜）；**全站禁留 Tailwind `animate-pulse`** |
  | **搜索命中高亮扫墨** | `.li-hl-mark`（参考 `#080`） | 全站所有 `<mark data-testid="search-highlight-mark">`（`JournalCard` 标题与摘录） |
  | **主异步提交 / 保存 / 重建** | `.li-action-btn` + `data-action-state="idle\|pending\|success"`（参考 `#160`） | 写入保存（`TheCore`）、日志编辑保存（`JournalDetail`）、重建索引（`HealthCenter`）、保存模型配置（`HostAgentGuide`）、智能搜索提交（`Recall`）全部就地演进底部暖金进度光束与按压微缩，**严禁保存瞬间弹全屏加载器覆盖按钮** |
  | **次级胶囊按钮悬浮与激活** | `.li-ghost-btn` + `data-active="true\|false"` | 写作底栏「元数据 / 附件」、搜索筛选开关等次级胶囊统一享 `260ms --ease-glide` 暖金微光边与图标/文字提亮 |
  | **无骨架异步读取等待** | `CelestialLoader`（`.li-loom-loader` **L2 织机光梭**） | 全站无固定骨架的异步读取点（搜索、单篇日记打开、已删档案、删除预检、健康诊断、索引/目录树检查、预览弹窗）统一使用与 M1 同源的极细水平光轨 + 暖金青尾流光梭，并带 **`180ms` 静默防闪烁宽限**（本地快查询直接呈现内容，零闪现）；**已淘汰旧版双环旋转行星球** |
  | **深色星室 / 界栏聚光悬停** | `handleSpotlightPointerMove` + `.li-slab` / `.li-exhibit` / `.li-metric` / `.li-facet`（参考 `#154`） | `Surface.tsx`、`Archives`、`FacetTopN`、`HostAgentGuide` 全覆盖，零位移（`planned` 模块走 `.li-planned-film` 胶片压纹冷中性反馈，不亮暖金光） |
  | **大图查看器** | `MediaLightbox.tsx`（参考 `#162`） | `JournalDetail` 与 `HostAgentAnswerPanel` 共用唯一组件（缩略图零黑闪过渡 + 桌面 1×–3× 缩放拖拽） |
  | **筛选列表 / 网格重排** | `useFlipGroup`（纯合成器 WAAPI `transform` 重排，参考 `#256`） | `OrbitStudio` 分类筛选卡片网格 + `Recall` 筛选结果列表同步接入，不单页孤用 |

**The Systematic Motion Parity Rule（「同类触点同动效，严禁逐页割裂」）. ** 〔enforced: compositor-motion-contract〕每一类交互触点在全站只能有一套权威动效原语（见上表）。禁止用 Tailwind `animate-pulse` 替代 `.li-skeleton-shimmer`，禁止回引已退役的 `glass-lens` / `feDisplacementMap` 折射滤镜或旧版 `animate-celestial-outer-spin` 旋转行星球，禁止在任何使用 `.li-metric` / `.li-exhibit` / `.li-facet` 的页面遗漏 `handleSpotlightPointerMove` 聚光绑定。
- **对称微光、零位移与滚动位置记忆**：所有交互微光（`Slab` 单格 / `leaf` / `RuledExhibit` 顶部金线 / `.li-ether-input` 表单输入框）统一使用 **`420ms --ease-symmetric` 对称渐入渐出**，**全站严禁任何悬停位移（包括箭头 `translate-x`）**；移动端不强行在滚动过程中触发自动悬停亮显（以原生 60fps 滚动流畅度为最高优先级，保留轻点 `:active` 暖金反馈）；从子页返回面板时自动恢复上次滚动位置。
- **去框化呼吸原则（Anti-Box-Nesting Rule）**：严防「框框套框框」——星室与陈列内部所有只读状态、元数据标签（`CLI`、`规划中`、`布局预览`）、日期竖柱、星期点阵、附件选择与列表行、搜索筛选面板与标签筛选项一律用**无框杂志排版**（秩序声部 + 中点 `·` + 极细分割线 + 底部细线输入）呈现，禁止给只读元素或筛选区套多层圆角方框/药丸边框。
- **青蓝语义统一原则（Cyan AI+ & Key-Notice Role）**：琥珀金（`--color-gold`）严格保留给主导航、主保存动作与核心视觉锚点（面积 ≤10%）；**所有与 AI+ 能力、智能辅助（AI 填充、定位、查天气、AI+ 提问/新对话/引文标记）及重要非报错提示（碎片保存说明、相近匹配提示、筛选外条数、碎片只读说明）统一使用空灵青蓝（`--color-cyan` / `.li-ghost-btn--cyan`）**，形成一眼可辨的视觉统一性；警告与报错仍严格保留琥珀橙（`--color-amber`）与珊瑚红（`--color-coral`）。
- **Kicker:** 秩序声部，0.6875rem，uppercase，letter-spacing 0.14em，用于英文/坐标层。
- **Title:** 面板四大板块章节抬头（罗马数字段号与神性标题）使用琥珀金（`--color-gold`）作为清晰锚点，其余卡片与工作台标题使用主文本色（`--color-primary`），叙事标题与陈列标题使用 Narrative / Divine voice。
- **Value:** 统计数字使用秩序声部、tabular numbers、青色（`--color-cyan`）或琥珀金作为稀有强调。

### The Warp Transition (超光速时空折叠)
- 切换页面（写入 / 搜索 / 面板）时，严禁硬切，也**严禁在页面切换间闪现转圈加载器（`PageLoader`）**。
- 路由 `<Suspense>` 使用完全静默的不可见占位；切出（`exit`）与解挂后切入（`.li-route-enter`）统一使用对称缓入缓出 **`620ms cubic-bezier(0.42, 0, 0.25, 1)`**，且覆盖所有二级子路由切换（如 `/studio` ↔ `/studio/:moduleId`，仅 `/` 与 `/home` 共用 key 以保持 Hero 到写入的无缝衔接）。

### Additional Architectural Design Rules (Phase 2 Distilled)
**The Symmetric Paired Motion Rule.** 〔advisory〕成对的展开/收起、进入/退出过渡（页面切换 `620ms`、浮层菜单 `480–620ms`、问候语淡隐/复现 `1100ms`）必须使用对称缓入缓出（`--ease-symmetric`）且双向时长一致；位移类元素（Zen 操作栏 `1100ms`、胶囊滑块 `420ms`）改用 `--ease-glide`，同样双向一致；禁止对收回/退出套用指数级 `ease-out` 导致“弹出优雅、收回一闪而逝”的割裂感。

**The Zero-Spinner Route Reveal & Constant Card Silhouette Rule.** 〔advisory〕页面路由之间禁止渲染转圈加载器；切入渐显必须绑定在 `<Suspense>` 解挂后的真实内容节点上。唤出临时操作栏（如 Zen 底部按钮）必须使用卡片内裁切托盘（`0px` 高度变化），不得在文档流里撑大卡片比例；移动端 Zen 态严禁动画化顶部布局高度与系统软键盘打架，坚持纯 `opacity` 淡隐并在退出 Zen 时归零页面滚动偏移。

**The Concentric Geometry & Locale-Invariant Control Rule.** 〔advisory〕嵌套圆角控件必须同心匹配曲率（胶囊内配胶囊，禁止小圆角方框顶出外圆弧）；分段切换器（`中 / EN`）各选项必须等宽；下拉菜单、桌面星轨控制台与顶栏语言可变胶囊必须按最宽语言（英文）锁定固定宽度（移动端菜单 `284px`、桌面控制台 `388px`、顶栏 `星轨 AI+ / Orbit AI+` 触发器 `144px`），并保证中英切换不折行、不跳高；所有导航浮层统一纯中性黑深磨砂底色（零蓝偏）；顶栏状态指示灯必须常驻固定占位槽、仅切透明度，禁止状态变化引发导航栏横向跳动；卡片顶栏标签使用流体 `clamp()` 单行缩放，杜绝窄屏折行。

### Signature Component — Global Loader (`CelestialLoader` · L2 织机光梭)
- **结构**：单条极细水平星轨（`sm: 88px / md: 148px / lg: 208px`，高 `2px`）+ 一束暖金至空灵青柔光拖尾光梭（`.li-loom-shuttle`）沿 `--ease-glide` 匀速滑过 + 下方极淡 `1px` 回声细线（`.li-loom-echo`）。与 M1 顶栏光丝滑槽及 `.li-action-btn` 进度光束同源血脉，零旋转晕眩（彻底淘汰早期双环旋转行星球）。
- **加载文字**：秩序声部（等宽体），`role="status"`，保留 tiered text（0–2s / 2–5s / 5s+ 三档文案自动升级）。
- **减动效降级**：`prefers-reduced-motion: reduce` 下关闭滑动，呈现静止柔和琥珀金光条。

---

## 8. Do's and Don'ts

### Do:
- **Do** 让琥珀金保持稀有。任意屏幕上金色使用面积 ≤10%。
- **Do** 对单向定位使用 `--ease-smooth: cubic-bezier(0.23, 1, 0.32, 1)`，对成对开合与路由淡出/淡入使用对称缓入缓出 `--ease-symmetric: cubic-bezier(0.45, 0, 0.25, 1)`，对胶囊滑块与 Zen 操作栏等位移类元素使用 `--ease-glide: cubic-bezier(0.4, 0, 0, 1)`。
- **Do** 按 motion tier 使用时长：micro/control `300–420ms`，menu/popover `480–620ms`，route fade `620ms`（零转圈、加载完毕后渐显），Zen greeting & action tray `1100ms`（双向同速同韵、零布局重排）。
- **Do** 在 Zen 操作栏收起时，于字数下方右对齐，用一行同色灰字提示退出方式：停笔 `3900ms` 后以 `1100ms` 纯 `opacity` 浮现（停笔满 5 秒时完全可见），继续输入即以同速淡出；操作栏回来时以 `320ms` 先行让位。
- **Do** 将核心交互区限制在 800px 最大宽度并绝对居中。
- **Do** 以中文为主、英文为辅进行导航标注。英文必须是微型下标。
- **Do** 优先使用 `transform` 和 `opacity` 做动画；必要的几何变化只能通过命名 CSS 变量、grid/flex track 或语义 class 编排，禁止在组件里临时动画化 `width`、`height`、`margin`。
- **Do** 保持背景运动低密度、低速度、低存在感：最多 1 个持续装饰动画（Star-Loom 涟漪），只用 transform/opacity；不要用 shadow blur 制造持续 GPU 光晕。
- **Do** 允许背景星光穿透界面元素。`mix-blend-mode: screen` 用于装饰边框和图标，正文使用 `text-shadow` 多层阴影模拟光影穿透。
- **Do** 使用渐变消隐边框替代均匀边框。四角微亮，中部消隐。

### Don't:
- **Don't** 使用 `backdrop-filter: blur()` 作为默认材质。除顶部导航胶囊、移动端菜单框体、提问导航行和不超过 `8px` 的临时图表 tooltip 外，优先使用深色半透明底、细边框和短 opacity/transform 动画。
- **Don't** 使用弹簧/弹跳/弹性动画。`spring`、`bounce`、`elastic` 全部被禁止。
- **Don't** 使用渐变文字（`background-clip: text`）。强调通过字重和字号实现，而非装饰性渐变。
- **Don't** 使用 `#000` 或 `#fff`。即使是中性色也要向品牌色调偏移。
- **Don't** 在组件命名中偏离 BIS 体系。保留 The Core / Recall / Archives 三个页面英文名，其余全部按 BIS 命名。
- **Don't** 将 retired local archives, prototypes, tool outputs, or historical
  workpacks 当作新的规范来源。
- **Don't** 让 Zen 模式下的非核心元素通过 `display: none`、`max-height: none -> 0`、移动端 `grid-template-rows` 高度折叠或独立 `height: 0` 破坏布局稳定性或与系统软键盘抢控视口；坚持纯 `opacity` 淡隐 + 定高卡片内槽（`0px` 高度变化）。
- **Don't** 在页面路由切换间闪烁转圈加载器，也不要让分段切换按钮宽窄不一、圆角顶破外胶囊，或让下拉菜单在中英文切换时改变宽度。
- **Don't** 直接复制粘贴 Stitch/Bolt 等 AI 生成的 code.html。必须经过转化协议。
- **Don't** 在同一层级混用三种字体声部。神性、秩序、叙事必须各司其职。
- **Don't** 对正文文本使用 `mix-blend-mode: screen`。背景明亮区域会导致可读性灾难。
- **Don't** 使用厚重的实体卡片边框和内阴影。卡片应该是轻薄的以太薄膜。
- **Don't** 在任何元素上使用鼠标悬停时的位移上浮效果（`translateY(-n px)`、`hover:translate-y`、Framer Motion `whileHover={{ y: ... }}` 等）。悬停反馈只允许边框亮度、底色、透明度或文字颜色的变化，不得产生任何位置偏移。入场动画和状态过渡中的位移不受此限制。
