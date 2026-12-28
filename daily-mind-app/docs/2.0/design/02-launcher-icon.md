# 02 · 安卓启动器图标

> SVG 源文件见 [`launcher/`](./launcher/)。这是自适应图标（Android 8.0 / API 26+）的三层规格 + 各密度导出表 + 深浅背景适配说明。

## 1. 自适应图标三层

| 层 | 文件 | 说明 |
|---|---|---|
| 背景层 | `ic_launcher_background.svg` | 满幅 108×108，深蓝→紫对角渐变 + 左上柔光；系统按图标外轮廓（圆/方/胶囊等）自动裁切 |
| 前景层 | `ic_launcher_foreground.svg` | 108×108，图形置于**中央 66dp 安全区**内；大脑轮廓 + 节点 + 四角星（cream + 浅紫） |
| 单色层 | `ic_launcher_monochrome.svg` | 108×108，单一颜色（黑，系统按主题着色）；用于 Android 13+「主题图标」 |

## 2. 几何规格

- 画布：**108 × 108 dp**（自适应图标标准）。
- 安全区：中央 **66 × 66 dp 圆形**（圆心 54,54，半径 33）。所有可辨识内容必须在安全区内，四周各留 ≥ 3dp 边距。
- 前景层图形（大脑标）缩放系数约 **0.17**，保证即使被裁切成圆形也完整可见。
- 圆角方外轮廓（Android 默认约 25% 圆角）由系统生成，背景层无需自带圆角。

## 3. 资源密度规格（导出表）

> 落地时用 `logo/logo-d-app-tile.svg`（512 圆角方）作为母版，导出以下 PNG；或直接以矢量 `drawable/` + `mipmap-anydpi-v26` 交付。

| 密度桶 | 标称 dpi | 图标像素 | 前景/背景（自适应） |
|---|---|---|---|
| mdpi | 160 | 48 × 48 | 108 × 108 dp |
| hdpi | 240 | 72 × 72 | 108 × 108 dp |
| xhdpi | 320 | 96 × 96 | 108 × 108 dp |
| xxhdpi | 480 | 144 × 144 | 108 × 108 dp |
| xxxhdpi | 640 | 192 × 192 | 108 × 108 dp |

- 传统 `ic_launcher.png` / `ic_launcher_round.png`：按上表 48/72/96/144/192 各出一张（圆角方用 `roundIcon` 时是圆形裁切）。
- 自适应：`mipmap-anydpi-v26/ic_launcher.xml` + 矢量背景/前景/单色层，只维护一套矢量即可覆盖所有密度。

## 4. 落地结构（供阶段 2/7 参考）

```text
res/
├─ drawable/ic_launcher_background.xml      ← 渐变背景（或用 @color 纯色）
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

> `monochrome` 仅 Android 13+ 识别；低版本忽略该标签，不影响。

## 5. 深浅背景适配

自适应图标自带**不透明背景层**，因此无论系统处于浅色/深色，图标的“底”都是固定的深蓝紫渐变，前景 cream 图形对比度恒定，无需按主题切换。

| 场景 | 处理 |
|---|---|
| 普通自适应图标 | 背景层固定渐变 + 前景 cream，两种系统主题下观感一致 |
| Android 13+ 主题图标 | 由 `monochrome` 单色层接管，跟随主题着色，只保留大脑轮廓 + 星点剪影 |
| 传统 `ic_launcher.png`（浅色桌面） | 用圆角方渐变底 + cream 标（`logo-d-app-tile` 同款），对比足够 |
| 传统 `ic_launcher.png`（深色桌面） | 同一张即可；若希望更“沉”，可选 `mipmap-night` 换成 `brand-navy` 纯底 `#1E2A6E` 版本（一般不必要） |
| 启动页（Android 12+ SplashScreen） | 沿用 `ic_launcher_foreground` 同款图形 + `brand-navy` 背景，见 `03-splash-animation.md` |

对比预览见 `ic_launcher_preview.svg`（左侧浅色桌面、右侧深色桌面，图标观感一致）。

## 6. 小尺寸可读性规则（24px 校验）

- 24px 下只保留：大脑外轮廓 + 中缝 + 右上四角星 + **最多 2 个**节点（顶部左右各一）。
- 删除内部脑回（4 条短弧）与小节点，避免糊成一片。
- 前景 cream 对渐变底对比 ≥ 3:1（大图形，达标）；单色层只靠剪影，不靠颜色。
- 落地后需在最小尺寸（如状态栏/最近任务）真机复核一遍。

## 7. 与现有资源的替换关系

- 现图标（`daily-mind-app/android/res/…/ic_launcher_foreground.xml`，深青底奶油灯泡 + 青色闪电）在阶段 2/7 替换为本文三层。
- 旧评审「灵感星火 / 晨光书页 / 灯泡升级」三选一已被 D-视觉 覆盖，不再沿用；本目录以“汇聚神经网络大脑”为唯一方向。
