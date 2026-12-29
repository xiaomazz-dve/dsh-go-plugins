# 阶段 7 发布收尾审计（2026-12-30）

审计对象：`main` 分支 `b7e96a3`（今日大脑 2.0.1，versionCode 6），以及当时手机上的 CI 调试签名安装包。  
审计依据：用户给出的 2.0 八阶段计划中的「阶段 7：测试、打包与正式发布」，并结合后续已变更的范围（文字助手；语音已移除；链接粘贴导入已移除；得到大脑改为官方接口）。

## 结论

阶段 7 尚未完成。核心功能、数据恢复、AI 助手工具权限、隐私开关、备份恢复等已有大量离线测试（本次基线 `make test`：157 个 Python 测试、节点测试全部通过）；但**正式发布所需的签名构建、发布预检、隐私/许可文档和最终安装验收**仍缺。

## 缺口

### 1. 正式构建与签名

- `.github/workflows/build-apk.yml` 只运行 `assembleDebug`，产出物使用 CI 每次重新生成的 Android Debug 签名；`app/build.gradle.kts` 没有 release `signingConfig`，也没有 release 构建任务。
- 手机上的 2.0.1 是调试签名（证书 SHA-256 `31f55d…`）。正式发布版必须使用长期保留的发布密钥；再次换签名会让用户无法覆盖升级。
- 本机已有长期密钥 `/root/.dsh/dailymind-app.keystore`（alias `dailymind`，证书 SHA-256 `a1fb4d…`），曾用于 1.3 版，可作为发布密钥；口令文件权限 600，不能进入仓库或日志。
- 缺少发布版 APK 预检脚本/步骤：包名、版本、签名证书、权限清单、ABI、是否 debuggable、是否可明文外联、体积等。

### 2. 版本与安全配置

- 当前版本 2.0.1 / versionCode 6；`MainActivity` 的 JS 桥 `version()` 返回硬编码 `"2.0"`。正式发布应统一版本号。
- `AndroidManifest.xml` 设置了 `usesCleartextTraffic="true"`，对全部域名放行明文；虽然 WebView 只加载 `127.0.0.1`，发布版应改为 `networkSecurityConfig`，只允许回环地址明文。
- 现有隐私说明（`personalize.py` 的 `privacy_notice`）仍列出已移除的「麦克风」「通知」权限说明；没有说明 `MANAGE_EXTERNAL_STORAGE`（所有文件访问）、后台 WorkManager 相关权限、得到大脑官方接口联网，以及应用数据只存手机本地。
- 权限现状（构建产物）：`INTERNET`、`READ_EXTERNAL_STORAGE`（maxSdk 32）、`MANAGE_EXTERNAL_STORAGE`，以及 WorkManager 引入的 `WAKE_LOCK`、`ACCESS_NETWORK_STATE`、`RECEIVE_BOOT_COMPLETED`、`FOREGROUND_SERVICE`。

### 3. 发布文档

- 缺少正式隐私政策、第三方依赖许可清单、面向用户的版本更新说明。
- `daily-mind-app/README.md` 仍是旧版描述（说应用依赖 DSH Go 后台、数据放共享目录、手工 `build_apk.sh` 构建），与当前 Chaquopy 独立内置后端、CI 构建不符。
- 根 `README.md` 的部分段落仍称「每日大脑」，且说后台由本机 DSH Go 运行。
- 应用内手册 `usage-guide.md` / `author-note.md` 基本符合当前版本，可在发布前复核。
- `CHANGELOG.md` 尚未记录 2.0.x 的独立应用、得到大脑官方接口、改名等变更。

### 4. 测试与兼容性

- 基线：`make test` 通过（157 Python + 47 Node 主逻辑 + 其他插件 Node 测试）。现有测试已覆盖 API Key 不落配置、不返回明文、日志脱敏、写工具二次确认、备份不含密钥、隐私同意门控、独立模式等。
- 缺：发布配置的自动检查（manifest 明文策略、版本号、签名配置、隐私文案与实际权限一致）；APK 产物校验步骤。
- 只有一台 vivo Android 16 设备可用；无法实测 Android 8–15、不同厂商省电/权限拒绝/多屏尺寸。发布说明应如实标注 minSdk 26、arm64-v8a 和已验证设备范围。

### 5. 真机安装风险

- 手机上现在是调试签名 2.0.1，且用户刚填好可用的得到大脑 API Key。换成正式签名 APK 时签名不同，必须先卸载旧版；应用私有数据和设置会被清除，API Key/模型 Key 需要重新填写。安装前必须备份 `files/dailymind` 并取得用户确认。

## 收尾动作

1. 增加 release 签名配置和发布工作流，生成正式签名 APK 并用预检脚本校验。
2. 收窄明文流量到回环地址；更新隐私说明以匹配实际权限与数据流。
3. 补齐隐私政策、第三方许可、版本更新说明，并更新过时 README。
4. 增加发布配置/隐私一致性测试并跑全量回归。
5. 记录真机兼容性范围；备份后安装正式版并做启动、数据、核心流程验收（安装前征得用户同意）。
