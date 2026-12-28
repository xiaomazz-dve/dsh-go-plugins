# 今日大脑 2.0 · UI 设计规范 · 01 颜色

> 阶段 2「UI 与品牌视觉升级」设计交付 · AI3 UI/UX 设计师（ux-review）· 2026-12-28
> 状态：设计交付（不改产品代码）。视觉方向以用户 2026-12-28 最终拍板为准：**科技极简、深蓝 + 紫色主色、深浅色模式、渐变柔光、统一圆角**；产品名 **今日大脑**。本文件**覆盖** `02-design-review.md` 中「暖纸 × 深青 × 灵感橙」的旧建议。
> **统一口径**：品牌基色、界面令牌、字体、圆角、间距、触控与动效参数，与同目录 [`00-brand-foundation.md`](./00-brand-foundation.md)（visual-dev · 品牌视觉唯一事实源）**保持同一组数值**。本文件与 `ui-tokens.css` 是「应用层语义用法」，不新增与品牌基础冲突的色值；页面/组件稿中的 `--color-*` 是 `--bg/--ink/--primary/...` 的同值别名（见 `ui-tokens.css` 末尾别名区）。
> 关联：`ui-tokens.css`（可直接接入的令牌）、`ui-02-typography-layout.md`、`ui-04-components.md`、`ui-08-accessibility.md`、visual-dev 的 `00-brand-foundation.md` / `04-motion-spec.md` / `05-empty-states.md`。
> 依据：`00-product-plan.md` 阶段 2、`phase0/00-decisions.md`（D-视觉、名称=今日大脑）、`phase0/02-feature-inventory.md`、`03-agent-voice-review.md`、`04-data-security-review.md`、`05-qa-release-review.md`。

---

## 1. 视觉方向一句话

**深墨蓝的安静底 + 一道蓝紫柔光，用最少的颜色把「记录—整理—行动」的重点点亮。**
深蓝负责品牌与主操作，紫色负责 AI 与「灵感/生成」；科技感来自干净网格、克制圆角、精准留白与柔和光晕，不做霓虹、玻璃拟态堆叠或复杂渐变。品牌图形（Logo/启动器图标/启动动画）以 visual-dev 的 `logo/`、`launcher/`、`motion/` 资产为准；应用内颜色全部取自本文令牌。

三条硬规则：

1. **每屏最多 1 个强渐变表面**：主按钮、AI 浮动按钮、AI 头像/用户气泡、首页概览卡的柔光属于同一组「品牌点亮」；一屏只允许一个主要渐变焦点，其余用浅表面 + 描边。
2. **正文不用渐变/品牌色**：正文、说明、标题一律用中性墨蓝文字；品牌蓝只用于链接、可点强调与图标，紫色用于 AI 标识和少量强调。
3. **状态不只靠颜色**：成功/警告/危险/失败必须同时有文字或图标，并满足对比度（见第 5 节）。

---

## 2. 品牌基色与渐变（与 `00-brand-foundation.md` 一致）

### 2.1 品牌基色（固定，不随主题变化）

| 名称 | 令牌 | Hex | 用途 |
|---|---|---|---|
| 品牌深蓝 | `--brand-navy` | `#1E2A6E` | 启动页/引导深色底、单色图标底、深色最深参考 |
| 品牌靛蓝 | `--brand-indigo` | `#4C5BD6` | 渐变中段、图形/强调、图标主描边参考 |
| 品牌紫 | `--brand-violet` | `#7C4DFF` | 渐变终点、星点、AI 强调、光斑 |
| 品牌奶油 | `--brand-cream` | `#F6F3FF` | Logo/图标上的前景亮色、深底文字参考 |

> 说明：品牌渐变起点为 `#2B3C93`（介于 `brand-navy` 与 `brand-indigo` 之间），与 `00-brand-foundation.md` 1.3 一致。

### 2.2 品牌渐变与柔光

| 令牌 | 值 | 用途 |
|---|---|---|
| `--brand-gradient` / `--gradient-brand` | `linear-gradient(135deg, #2B3C93 0%, #4C5BD6 55%, #7C4DFF 100%)` | 主按钮、AI 浮动按钮、AI 用户气泡、主 CTA、启动/引导主视觉 |
| `--brand-gradient-soft` | `linear-gradient(135deg, #4C5BD6 0%, #7C4DFF 100%)` | 品牌图形/柔光（低透明度使用）；不直接铺正文 |
| `--gradient-brand-pressed` | `linear-gradient(135deg, #23317B 0%, #3F4DBE 55%, #6B3FE0 100%)` | 渐变按钮按下态（不靠透明度/黑影） |
| `--gradient-brand-soft` | 浅色：`linear-gradient(140deg, rgba(76,91,214,.10), rgba(124,77,255,.08))`；深色：`.24` → `.18` | 概览卡/总结卡的柔光底、标签轻品牌底 |
| `--glow-brand` | `radial-gradient(60% 60% at 50% 40%, rgba(124,77,255,.32), transparent 70%)` | 启动/引导/AI 头像背后的柔光球（装饰，不承载正文） |
| `--glow-ai-orb` | 紫/蓝/紫多层径向（见令牌文件） | AI 头像/助手标识/AI 浮动按钮高光体 |
| `--gradient-onboarding` | 以 `#1E2A6E` 为底、左上靛蓝光 + 右下紫光 + 向 `#0D1120` 收尾（见令牌文件） | 启动页与首次引导的深色品牌表面（两种主题一致） |

**渐变使用规则**

- ✅ 允许：主按钮（白字）、AI 浮动按钮（白色 sparkle 图标）、AI 用户气泡（白字）、选中态指示条、启动/引导主视觉、首页概览/报告总结卡的低透明度柔光。
- ❌ 禁止：正文、长段落、报告正文用渐变底；同一屏出现 2 个及以上大面积渐变卡；用渐变做「科技感装饰条」贯穿页面；霓虹发光描边；两种渐变叠加导致文字对比不足。
- 需要「AI/生成中」的感觉时用柔光（`--glow-*`）+ 紫色图标，而不是整块渐变。
- 深色模式下渐变不变（品牌色恒定），但柔光透明度约降到 **0.6**（`00-brand-foundation.md` 1.3）；避免刺眼。

---

## 3. 浅色与深色语义色

浅色/深色两套由 `<html data-theme>` 切换。下表为品牌基础令牌（实现首选）；页面稿的 `--color-*` 别名与其同值（见 `ui-tokens.css`）。

### 3.1 表面、文字、描边

| 语义 | 令牌（品牌基础） | 页面稿别名 | 浅色 | 深色 | 用途 |
|---|---|---|---|---|---|
| 页面底 | `--bg` | `--color-bg` | `#F5F7FC` | `#0D1120` | 冷调浅蓝 / 深藏蓝黑 |
| 页面柔光 1/2 | `--bg-glow-1/2` | `--color-bg-glow-1/2` | 蓝 `.10` / 紫 `.09` | 蓝 `.26` / 紫 `.22` | 仅首页/启动/引导/空态背景光斑 |
| 卡片表面 | `--surface` | `--color-surface` | `#FFFFFF` | `#151A2C` | 卡片、弹层主体 |
| 次级表面 | `--surface-soft` | `--color-surface-2` | `#EFF2FB` | `#1B2136` | 输入框、筛选项槽、次级按钮、内嵌区块 |
| 下沉表面 | `--surface-sunken` | `--color-surface-3` | `#E7EBF6` | `#090C16` | 分段底槽、进度底、骨架/禁用底 |
| 反色表面 | `--surface-inverse` / `--toast-bg` | `--color-surface-inverse` | `#151A2E` | `#EDF0FA` | 反色提示、Toast |
| 玻璃表面 | `--surface-glass`（扩展） | `--color-surface-glass` | `rgba(255,255,255,.82)` | `rgba(21,26,44,.82)` | 底部弹层/悬浮元素（配 blur，需纯色降级） |
| 顶栏底 | `--header-bg`（扩展） | `--color-header-bg` | `rgba(245,247,252,.86)` | `rgba(13,17,32,.84)` | 吸顶顶栏 |
| 底栏底 | `--dock-bg`（扩展） | `--color-dock-bg` | `rgba(255,255,255,.90)` | `rgba(21,26,44,.88)` | 悬浮底部导航 |
| 描边 | `--border` | `--color-border` | `#E1E6F2` | `#2A3148` | 卡片/输入框 1px 描边 |
| 强描边 | `--border-strong` | `--color-border-strong` | `#C7CEE3` | `#39415C` | 悬停/选中描边、输入框 hover |
| 分隔线 | `--divider`（扩展） | `--color-divider` | `#EDF0FA` | `#1E2439` | 列表项分隔 |
| 主文字 | `--ink` | `--color-text` | `#151A2E` | `#EDF0FA` | 标题、正文（浅色对底约 16.1:1） |
| 次文字 | `--ink-secondary` | `--color-text-secondary` | `#3A435E` | `#C4CAE0` | 说明、副标题 |
| 弱文字 | `--ink-muted` | `--color-text-tertiary` | `#5A6478` | `#9AA3BE` | 时间、计数、辅助（浅色对底约 5.5:1） |
| 禁用文字 | `--ink-disabled`（扩展） | `--color-text-disabled` | `#9AA2B8` | `#5A627D` | 仅装饰/禁用，不用于必须阅读的信息 |
| 主色上文字 | `--on-primary` | `--color-text-inverse` | `#FFFFFF` | `#101538` | 浅色主色/渐变上的白字；深色实底主色上的深字 |
| 品牌上文字 | `--on-brand`（扩展） | `--color-text-on-brand` | `#FFFFFF` | `#FFFFFF` | 品牌渐变按钮/气泡上的文字 |

### 3.2 品牌与语义色

| 语义 | 令牌（品牌基础） | 页面稿别名 | 浅色 | 深色 | 浅底 / 深底（`-soft`） | 用途 |
|---|---|---|---|---|---|---|
| 品牌主色（文字/图标/实底） | `--primary` | `--color-brand-blue` | `#2B3C93` | `#8FA0F2` | `#E6EAFB` / `#232C55` | 链接、选中图标、主色文字强调 |
| 主色悬停 | `--primary-hover` | `--color-brand-blue-hover` | `#23317B` | `#A5B4FF` | — | 悬停/按下文字 |
| 点睛紫（AI/强调） | `--accent` | `--color-brand-purple` | `#6D45E0` | `#B9A4FF` | `#EFEAFD` / `#2C2456` | AI 标记、AI 模式、星点、生成类强调 |
| 链接 | `--primary` | `--color-link` | `#2B3C93` | `#8FA0F2` | — | 可点文字；正文内需下划线或明显链接样式 |
| 成功 | `--success` | `--color-success` | `#177A4C` | `#63D79C` | `#E6F4EC` / `#123426` | 已连接、已完成、导入成功 |
| 警告 | `--warning` | `--color-warning` | `#A55A08` | `#F0B45C` | `#FCF1E0` / `#33260F` | 未连接、未整理、需要注意 |
| 危险 | `--danger` | `--color-danger` | `#C02A1E` | `#FF8E80` | `#FCE9E6` / `#3A1D1A` | 删除、清除、失败、不可恢复 |
| 信息 | `--primary`（`--info` 别名） | `--color-info` | `#2B3C93` | `#8FA0F2` | `#E6EAFB` / `#232C55` | 说明、提示、AI 数据说明 |
| 焦点环 | `--focus-ring` | `--color-focus-ring` | `#4C63D6` | `#A5B2FF` | — | 键盘/外接设备焦点（见 ui-04） |
| 选区 | `--selection-bg`（扩展） | `--color-selection` | `#E6EAFB` | `#2A3563` | — | 文本选中、批量选中背景 |
| 遮罩 | `--scrim` | `--color-scrim` | `rgba(13,17,32,.42)` | `rgba(0,0,0,.60)` | — | 弹层/对话框背后 |
| 悬停叠加 | `--hover-overlay`（扩展） | `--color-overlay-hover` | `rgba(13,17,32,.04)` | `rgba(255,255,255,.06)` | — | 仅桌面/键鼠/触控笔 |
| 按下叠加 | `--pressed-overlay`（扩展） | `--color-overlay-pressed` | `rgba(13,17,32,.08)` | `rgba(255,255,255,.10)` | — | 所有可点元素按下态 |
| Toast 底/字 | `--toast-bg` / `--toast-ink` | `--color-toast-bg/text` | `#151A2E` / `#FFFFFF` | `#EDF0FA` / `#0D1120` | — | 轻提示 |
| 骨架 | `--skeleton-bg`（扩展） | `--color-skeleton` | `#EEF1FA` | `#1F2640` | — | 加载占位 |

### 3.3 深色主题要点

- 深色不是浅色的简单反色：**蓝/紫在深色里提高明度**（`#2B3C93 → #8FA0F2`、`#6D45E0 → #B9A4FF`），保持文字对比；主按钮仍用品牌渐变 + 白字（渐变两端白字对比 4.8:1 以上）。
- 深色卡片靠 `--surface`（`#151A2C`）与 `--bg`（`#0D1120`）的明度差 + 1px 描边分层；**阴影减弱、光晕增强**，不要大面积灰色阴影。
- 深色背景的蓝紫光斑透明度比浅色高（`.22–.26` vs `.09–.10`）；但不要让光斑穿过正文。
- 启动页、首次引导在**两种主题下都用深色品牌表面**（`--gradient-onboarding` / `brand-navy` 家族），保证品牌第一印象统一；其余页面跟随主题。

---

## 4. 主题切换规范

1. 默认 **跟随系统**；设置 → 外观可改为「浅色 / 深色」。
2. 应用逻辑在首屏绘制前解析主题并写入 `document.documentElement.dataset.theme = "light" | "dark"`；选择「跟随系统」时监听 `prefers-color-scheme` 变化。
3. 同步更新 Android 状态栏/导航栏：浅色主题 = 浅底深色图标（`windowLightStatusBar=true`），深色主题 = 深底浅色图标；WebView 背景色与 `--bg` 一致，避免启动闪白。
4. **不要开启 WebView 强制反色**（`setForceDark` 已废弃且破坏品牌色）；所有深色颜色显式定义。
5. `color-scheme` 随主题切换（令牌文件已写），让原生表单控件、滚动条跟随。
6. 图片/插画：线描图标用 `currentColor` 自动适配；空态插画的蓝紫渐变在深色下降低/调整光晕亮度，不能简单反相。
7. 启动器图标/启动画面由 visual-dev 出深浅背景适配版本（`02-launcher-icon.md`）；应用内启动页使用 `--gradient-onboarding`，与 `03-splash-animation.md` 的 S0 深蓝渐变一致。

**验收**：两个主题、所有页面、所有状态（空/加载/错误/离线/弹窗）都要检查；禁止出现「浅色页面里嵌一块纯黑块」「深色里一块纯白输入框」这类遗留。

---

## 5. 对比度与可达性

> 数值为按 WCAG 相对亮度公式的**估算**，实施后用工具复核（目标：正文/小字 ≥ 4.5:1，大字与图形 ≥ 3:1）。不允许用颜色作为唯一信息载体。

| 前景 / 背景 | 浅色对比度（约） | 深色对比度（约） | 结论 |
|---|---|---|---|
| 主文字 `#151A2E` / 白 | 17.2:1 | — | 正文、标题 |
| 主文字 `#151A2E` / 页面底 `#F5F7FC` | 16.1:1 | — | 正文 |
| 次文字 `#3A435E` / 白 | 9.8:1 | — | 说明文字 |
| 弱文字 `#5A6478` / 白 | 5.9:1 | — | 时间、辅助（12px+） |
| 弱文字 `#5A6478` / 页面底 | 5.5:1 | — | 辅助 |
| 品牌主色 `#2B3C93` / 白 | 9.7:1 | — | 链接、强调 |
| 点睛紫 `#6D45E0` / 白 | 5.9:1 | — | AI 文字强调 |
| 白字 / 渐变 `#2B3C93` → `#4C5BD6` → `#7C4DFF` | 9.7 → 5.6 → 4.8:1 | 同左 | 主按钮、用户气泡、FAB |
| 成功 `#177A4C` / 白 | 5.4:1 | — | 状态文字 |
| 警告 `#A55A08` / 白 | 5.2:1 | — | 状态文字 |
| 危险 `#C02A1E` / 白 | 5.9:1 | — | 危险文字/按钮 |
| 成功/警告/危险 文字 / 各自 `-soft` 底 | 4.7 / 4.6 / 5.0:1 | — | 软底徽章/提示条（小字用 600 字重更稳） |
| 深色主文字 `#EDF0FA` / 卡片 `#151A2C` | — | 15.2:1 | 正文 |
| 深色次文字 `#C4CAE0` / 卡片 | — | 10.6:1 | 说明 |
| 深色弱文字 `#9AA3BE` / 卡片 | — | 6.9:1 | 时间、辅助 |
| 深色品牌主色 `#8FA0F2` / 卡片 | — | 7.0:1 | 链接、强调 |
| 深色点睛紫 `#B9A4FF` / 卡片 | — | 8.1:1 | AI 强调 |

补充规则：

- **Placeholder** 不能太浅：浅色用 `--ink-muted`，深色用 `--ink-muted`；placeholder 不能替代字段标签（见 ui-08）。
- **禁用态**：文字用 `--ink-disabled` 且不能作为唯一信息；禁用控件需文字说明原因（例如「未连接 AI」）。
- **白色文字只能放在品牌渐变、主色实底、或深色表面**；不要在浅色底上放白字；深色主题中若用实底 `--primary`（浅靛），其上文字用 `--on-primary`（`#101538`）。
- **状态徽章**必须带文字（如「已连接」「未完成」），软底 + 深字；不要只给一个红/绿圆点。
- **表单错误**：字段描边用 `--danger` + 错误文字 + 图标；不要只变红。
- **链接**：正文内链接用主色 + 下划线（悬停或提高对比），不依赖颜色区分；按钮/底部导航等有形状线索的可不加下划线。
- **图表**（若后续出现）：只用主色/点睛紫 + 中性灰 3 色序列，配图例文字与直接标注；不用红绿作为唯一区分。
- **焦点可见**：所有可聚焦元素：`outline: var(--focus-ring-width) solid var(--focus-ring); outline-offset: var(--focus-ring-offset); border-radius: 继承`。不要用 `outline: none` 替代。

---

## 6. 旧界面与新令牌的映射（阶段 2 替换用）

| 旧值 / 旧用法（`local-daily-mind/backend/app/styles.css`） | 2.0 令牌 | 说明 |
|---|---|---|
| `--bg #f7f5f0`（暖米纸） | `--bg` `#F5F7FC` | 冷调近白，配深蓝紫 |
| `--card #ffffff` | `--surface` | 白卡 + 1px 冷色描边 |
| `--ink #1f2933` / `--ink-soft #52606d` / `--muted #7b8794` | `--ink` / `--ink-secondary` / `--ink-muted`（`#5A6478`） | 旧 muted 太浅（约 3.4:1），新值对底 5.5:1 |
| `--accent #2f5d62`（深青） | `--primary`（浅色 `#2B3C93` / 深色 `#8FA0F2`） | 主色由青改深蓝 |
| `--accent-soft #e3efec` | `--primary-soft` | |
| `--warn #b45309` / `--danger #b42318` / `--good #1f7a4d` | `--warning` / `--danger` / `--success` 及对应 `-soft` | 状态语义保留，换色值 |
| 品牌橙点 `radial-gradient(#ffe7b8, #e8a64b, #b96f1e)` | 品牌图形（visual-dev `logo/`）/ AI 光球 `--glow-ai-orb` | 取消暖橙；品牌点亮改为深蓝紫柔光 |
| 旧启动图标：深青底 + 奶油灯泡 + 闪电 | 由 visual-dev 按「汇聚·神经网络大脑」出新图标 | 本文件不定义图形资产；应用内使用要求见 ui-03 |
| 硬编码颜色（`#faf8f4`、`#f7f2e6`、`#bcd7d2`、`#eef1f4` 等） | 一律删除，改用语义令牌 | 阶段 2 收口 |
| 旧字号 11–22px 共 14 档 | 7 档（12–28px，见 ui-02） | 最小 12px，正文 16px |
| 旧圆角 8–22px 约 10 档 | 6 档（8/12/16/20/24/999） | 统一 |
| 旧品牌渐变/圆角 | 深蓝紫渐变、蓝紫光晕（见 2.2） | 旧暖色方案作废 |

> 旧「暖纸/深青/橙」与 `02-design-review.md` 的视觉提案作废；该文件中的信息架构、引导、文案、无障碍与动效原则仍然有效，颜色与品牌方向以本文件、`ui-tokens.css` 与 visual-dev 的 `00-brand-foundation.md` 为准。本文件与 visual-dev 的数值一致；如未来出现差异，**颜色/字体/圆角/间距以 `00-brand-foundation.md` 为唯一事实源**，本文件优先更新对齐。

---

## 7. 颜色使用速查（实现时对照）

| 场景 | 背景 / 描边 | 文字 / 图标 |
|---|---|---|
| 页面 | `--bg`（可叠加首页柔光） | `--ink` |
| 普通卡片 | `--surface` + 1px `--border`，圆角 `--radius-md` | 标题 `--ink`，说明 `--ink-secondary` |
| 概览/总结/英雄卡 | `--surface` + `--gradient-brand-soft` 柔光 + 1px `--border`，圆角 `--radius-lg` | 保持中性文字；强调数字用 `--primary` |
| 主按钮 | `--brand-gradient`（=`--gradient-brand`），按下 `--gradient-brand-pressed`，圆角 `--radius-sm` | `--on-brand`（白字）+ 白图标 |
| 次按钮 | `--surface-soft` 或透明 + 1px `--border-strong`，圆角 `--radius-sm` | `--ink` / 主色图标 |
| 文字按钮 | 透明 | `--primary`（AI 相关可用 `--accent`） |
| 危险按钮 | `--danger-soft` 底 + 文字 `--danger` + 1px `--danger` 描边（确认弹窗内） | `--danger` 文字 |
| 选中标签（chip/分段） | `--primary-soft` + 1.5px `--primary` | `--primary`，600 字重，可加勾选图标 |
| 未选中标签 | `--surface-soft` + 1px `--border` | `--ink-secondary` |
| 成功/警告/危险提示条 | 对应 `-soft` 底 + 图标 | 对应语义色 + 标题 `--ink` |
| AI 元素 | 头像 `--glow-ai-orb`；用户气泡 `--gradient-brand`；助手气泡 `--surface` + 描边 | AI 标签/图标 `--accent`；用户气泡白字 |
| 底部导航（悬浮） | `--dock-bg` + blur + 1px `--border`；选中指示条 `--gradient-brand` | 未选 `--ink-muted`，选中 `--primary`；带文字标签 |
| 输入框 | `--surface-soft` 或 `--surface` + 1px `--border`；聚焦 `--primary` 描边 + `--focus-ring` | 输入文字 `--ink`；placeholder `--ink-muted` |
| 遮罩/弹层 | `--scrim`；弹层 `--surface`，圆角 `--radius-sheet` | `--ink` |
| 启动/引导（固定深色品牌表面） | `--gradient-onboarding` / `--brand-navy` | `--brand-cream` / 白 .78 / 白 .56（仅装饰/次要提示） |
| 空状态插画 | 线性主描边 `#4C5BD6`、装饰虚线 `#C7CEE3`、紫星点 `#7C4DFF`（visual-dev `empty/` 母版） | 标题 `--ink`，说明 `--ink-muted` |

---

## 8. 禁止事项

- ❌ 引入第三种品牌色（荧光青、玫红、金色）做装饰；状态色只用于状态。
- ❌ 用纯黑 `#000` / 纯白 `#fff` 大面积铺底（深色用 `#0D1120` 系藏蓝，浅色用 `#F5F7FC`/`#FFFFFF`）。
- ❌ 正文、输入内容、报告长文上用渐变或低透明度文字；禁用字号小于 12px 的文字。
- ❌ 只靠颜色表示选中/完成/错误/危险/成功。
- ❌ 在品牌渐变上叠加另一种渐变、发光阴影或半透明遮罩导致对比下降（白字对渐变末端仅约 4.8:1，不要再压低）。
- ❌ 深色模式直接把浅色卡片反相或开启 WebView 强制深色；应用内 SVG 用死色（不用 `currentColor`）。
- ❌ 使用非令牌色值/非圆角档位（8/12/16/20/24/999 之外）。
- ❌ 用与 `00-brand-foundation.md` 不同的色值「另起一套」；设计评审或实现如发现偏差，以品牌基础为准并回改本文。

---

*变更记录：2026-12-28 初稿；同日按用户拍板方向与 visual-dev `00-brand-foundation.md` 统一色值、渐变、字体、圆角、间距与控件尺寸后重写。旧暖纸色方案作废。*
