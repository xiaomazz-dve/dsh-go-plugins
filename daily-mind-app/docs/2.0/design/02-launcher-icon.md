# 02 · 安卓启动器图标

> SVG 源文件见 [`launcher/`](./launcher/)。主标已按用户定稿更新为「圆环 + 大脑 + 打开的书」（深蓝底 + 米白线），替代早期「汇聚·神经网络大脑」方向。

## 1. 自适应图标三层

| 层 | 文件 | 说明 |
|---|---|---|
| 背景层 | `ic_launcher_background.svg` | 满幅 108×108，**深蓝底 `#1E2A6E`** + 左上极淡柔光；系统按图标外轮廓（圆/方/胶囊等）裁切 |
| 前景层 | `ic_launcher_foreground.svg` | 108×108，透明底，**米白线 `#F6F3FF`** 的圆环 + 大脑 + 打开的书，置于中央 66dp 安全区内 |
| 单色层 | `ic_launcher_monochrome.svg` | 108×108，单一颜色（黑，系统按主题着色），图形与前景层一致 |

## 2. 几何规格

- 画布：**108 × 108 dp**（自适应图标标准）。
- 安全区：中央 **66 × 66 dp 圆形**（圆心 54,54，半径 33），内容四周留 ≥ 3dp 边距。
- 前景层图形（圆环外缘 388/512 宽）缩放系数约 **0.155**，圆环外缘落在安全区内，裁切成圆形也完整。
- 外轮廓圆角由系统生成，背景层为纯色满幅、无需自带圆角。

## 3. 资源密度规格（导出表）

> 落地时用 `logo/logo-mark-primary.svg`（512 深蓝底母版）导出 PNG；或直接以矢量 `drawable/` + `mipmap-anydpi-v26` 交付。

| 密度桶 | 标称 dpi | 图标像素 | 前景/背景（自适应） |
|---|---|---|---|
| mdpi | 160 | 48 × 48 | 108 × 108 dp |
| hdpi | 240 | 72 × 72 | 108 × 108 dp |
| xhdpi | 320 | 96 × 96 | 108 × 108 dp |
| xxhdpi | 480 | 144 × 144 | 108 × 108 dp |
| xxxhdpi | 640 | 192 × 192 | 108 × 108 dp |

- 传统 `ic_launcher.png` / `ic_launcher_round.png`：按 48/72/96/144/192 各出一张（`roundIcon` 为圆形裁切）。
- 自适应：`mipmap-anydpi-v26/ic_launcher.xml` + 矢量背景/前景/单色层，一套矢量覆盖所有密度。

## 4. 落地结构（供阶段 2/7 参考）

```text
res/
├─ drawable/ic_launcher_background.xml      ← 深蓝纯色（@color 或矢量渐变）
├─ drawable/ic_launcher_foreground.xml      ← 前景矢量（安全区）
├─ drawable/ic_launcher_monochrome.xml      ← 单色矢量（Android 13+）
├─ mipmap-anydpi-v26/ic_launcher.xml        ← <adaptive-icon> 组装三层
├─ mipmap-anydpi-v26/ic_launcher_round.xml  ← roundIcon
└─ mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png (+ round)
```

```xml
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background"/>
    <foreground android:drawable="@drawable/ic_launcher_foreground"/>
    <monochrome android:drawable="@drawable/ic_launcher_monochrome"/>
</adaptive-icon>
```

## 5. 用色说明

| 项 | 值 | 来源 |
|---|---|---|
| 图标背景 | 深蓝 `#1E2A6E`（solid） | 用户参考图「深蓝色背景」；= 品牌 `brand-navy` |
| 图标线条 | 米白 `#F6F3FF` | 用户参考图「米白色线条」；= 品牌 `brand-cream` |
| 左上柔光 | `#3D4FC4`（低透明度，可选） | 品牌靛蓝，仅作细微层次，不改变“纯深蓝底”观感 |
| 渐变备选 | `#2B3C93 → #4C5BD6 → #7C4DFF` | 若希望背景带蓝紫渐变（品牌渐变），可作为深色/装饰变体；主图标默认纯深蓝 |

> 参考图是纯深蓝底，故主图标用 `#1E2A6E` 纯色；品牌蓝紫渐变仍用于应用内 UI（见 `00-brand-foundation.md` / ux-review 的 `ui-tokens.css`）。若负责人希望图标也用渐变底，把 `ic_launcher_background.svg` 的纯色替换为品牌渐变即可，其余层不变。

## 6. 深浅背景适配

| 场景 | 处理 |
|---|---|
| 普通自适应图标 | 背景层固定深蓝 `#1E2A6E`，前景米白线，两种系统主题下观感一致 |
| Android 13+ 主题图标 | 由 `monochrome` 单色层接管，跟随主题着色，只保留圆环 + 大脑 + 书剪影 |
| 传统 `ic_launcher.png`（浅/深色桌面） | 同一张深蓝底圆角方即可，米白线对比足够，无需 `mipmap-night` 变体 |
| 启动页（Android 12+ SplashScreen） | 前景层同款图形 + 深蓝底，见 `03-splash-animation.md` |

对比预览见 `ic_launcher_preview.svg`（左侧浅色桌面、右侧深色桌面，图标观感一致）。

## 7. 小尺寸可读性规则（24px 校验）

- 24px 下只保留：外圈圆环 + 大脑半球轮廓 + 中缝 + 1 条脑回/侧 + 书页外轮廓；书页文字线与第二脑回可省略。
- 米白线对深蓝底对比约 10:1（图形 ≥ 3:1，达标）；单色层只靠剪影，不靠颜色。
- 落地后需在最小尺寸（状态栏/最近任务）真机复核。

## 8. 与现有资源的替换关系

- 现图标（`daily-mind-app/android/res/…/ic_launcher_foreground.xml`，深青底奶油灯泡 + 闪电）在阶段 2/7 替换为本文三层。
- 早期「灵感星火/晨光书页/灯泡升级」「汇聚大脑」均已弃用；本目录「圆环 + 大脑 + 打开的书」为唯一方向。
