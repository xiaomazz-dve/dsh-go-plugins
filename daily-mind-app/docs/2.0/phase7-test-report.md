# 阶段 7 测试与发布报告（2026-12-30）

对应计划：`daily-mind-app/docs/2.0/00-product-plan.md` 阶段 7「测试、打包与正式发布」。  
对应代码：`main` 提交 `e427598`（在 `66eeadf` 的发布收尾改动上修复了 APK 校验脚本）。  
正式构建工作流：GitHub Actions `release-apk.yml`，运行 `52568236697`，成功。

## 1. 发布产物

| 项目 | 结果 |
| --- | --- |
| 产物 | `dailymind-2.0.2-release.apk`（CI artifact `dailymind-release-apk`） |
| 大小 | 24,977,091 字节（23.82 MiB） |
| SHA-256 | `cb81c4caf011c64855b7297db31ca9fa7d28d2dc379b5cd755cc7305e7972ff9` |
| 包名 | `com.xiaomazz.dailymind` |
| 版本 | versionName `2.0.2` / versionCode `7` |
| 应用名 | 今日大脑 |
| minSdk / targetSdk | 26 / 36 |
| ABI | `arm64-v8a` |
| 签名证书 | `a1fb4d86adb6e244923b0d5874fb9c36054cc71c31929bed49b6afd55002611d`（发布密钥，非 Debug） |
| 调试标志 | 不可调试（release build） |

## 2. 自动测试

### 离线测试（本地 + release workflow 的 test job）

- `make test` 通过：Python 165 个测试（原有 157 + 新增 8 个发布配置测试）、Node 主逻辑 47 个测试、其他插件 Node 测试与清单检查全部通过。
- 新增 `local-daily-mind/test/test_release.py`，覆盖：
  - manifest 只允许回环地址明文 HTTP、禁用备份；
  - 权限不包含已移除的麦克风/通知/定位/通讯录/短信等；
  - 版本号 2.0.2 / 7、release 签名环境变量配置且仓库中无密钥文件；
  - bridge 版本读取真实安装包版本；
  - release workflow 运行测试、签名 release 构建和 APK 校验；
  - 隐私政策、第三方许可、发布说明、README、使用说明存在并包含必要内容；
  - 隐私说明与实际权限/数据流一致（得到大脑采集、所有文件访问、后台任务）。
- 原有安全相关测试仍通过：API Key 不写配置/不返回明文/日志脱敏、备份不含密钥、写工具需确认、拒绝后无副作用、隐私同意门控等。

### APK 预检（`scripts/verify_apk.py`）

- GitHub Actions 内运行并通过；本机用同一脚本复核下载的 APK 也通过（本机 `zipalign` 较旧，跳过 16 KB 对齐检查；CI 的 build-tools 36 已通过该项）。
- 校验项：文件大小、包名、versionName/versionCode、应用标签、minSdk/targetSdk、ABI、必需/禁止权限、是否可调试、签名证书、签名方案、`allowBackup=false`、`usesCleartextTraffic=false`、networkSecurityConfig、关键 APK 资源和原生库。
- 构建产物权限：INTERNET、READ_EXTERNAL_STORAGE（maxSdk 32）、MANAGE_EXTERNAL_STORAGE、WAKE_LOCK、ACCESS_NETWORK_STATE、RECEIVE_BOOT_COMPLETED、FOREGROUND_SERVICE，以及 AndroidX 的签名级 DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION。

## 3. 安全与隐私核对

- 发布密钥长期保留在维护者本机（`~/.dsh/dailymind-app.keystore`，本次未写入仓库），并配置为 GitHub Actions Secrets；仓库扫描未发现 `.jks` / `.keystore` / 口令文件。
- 明文 HTTP 仅限 `127.0.0.1` 与 `localhost`；未配置全局 `usesCleartextTraffic=true`。
- 应用数据保存于私有目录；模型 Key 与得到大脑 API Key 走 Android Keystore 加密存储；导出备份不包含密钥。
- 隐私说明已移除麦克风/通知说明，新增得到大脑采集、所有文件访问和后台任务说明；新增隐私政策与第三方许可清单。

## 4. 兼容性核对与限制

已核对：
- manifest 声明 minSdk 26 / targetSdk 36，单 ABI `arm64-v8a`；
- 在现有 vivo 手机（Android 16，arm64-v8a）上可安装/启动（此前的 2.0.1 调试版；正式版见下方真机验收）；
- 明文回环策略、文件权限读取、WorkManager 后台权限已做静态与构建产物检查。

未覆盖（如实记录）：
- 没有第二台不同 Android 版本/厂商的设备，也没有模拟器矩阵；Android 8–15、其他厂商省电策略、不同屏幕尺寸/字体缩放未逐项实测。
- 权限永久拒绝、后台任务被系统强杀、旧共享目录迁移中断等场景没有在真机上做故障注入；相关离线单元测试覆盖了数据迁移/备份/权限门控的核心逻辑。
- 本次发布定位为可自行安装 APK 的个人开源版本，不承诺应用商店上架/备案资质。

## 5. 真机安装与验收

执行日期：2026-12-30，设备：vivo，Android 16，arm64-v8a。

1. 用户确认后备份 `files/dailymind`（备份 tar 9.9 MB，SHA-256 `15d7a507…`，包含 2 条收件箱系统说明、`daily/2026-12-29` 日报与配置）。
2. 卸载调试签名 2.0.1，安装正式签名 2.0.2。正式版按发布配置不可调试，因此 `run-as` 无法写回私有目录。
3. 为恢复数据，临时在独立分支构建了**同一发布密钥签名、同一 versionCode 7、带 debuggable 标记**的恢复包；用它覆盖安装后把备份写入 `files/dailymind`，再覆盖安装回正式签名、不可调试的 2.0.2。临时分支、提交和对应 Actions 运行/产物已删除。
4. 最终安装确认：`versionName=2.0.2`、`versionCode=7`，`pkgFlags=[ HAS_CODE ALLOW_CLEAR_USER_DATA ]`（不在 DEBUGGABLE 列表）。
5. 启动验证：进程正常，logcat 无 FATAL/后端启动失败/明文策略拦截错误；首页可正常加载（截图确认「今日大脑」界面）。回环 HTTP 限制在真机上生效且不影响页面加载。
6. 数据状态：备份中的 2 条系统说明、12-29 日报、配置（包括 `dedaoClientId`）已恢复；备份中的 `sources` 本来就是 0 条，所以首页仍显示「还没有导入源」是符合备份状态的。API Key 和模型 Key 存在系统安全存储，卸载后按设计清空，需用户在正式版中重新填写；得到大脑 API Key 填入后需重新「添加来源 → 立即导入」。

### 验收结论

- 正式签名 APK 的构建、校验、安装、启动、数据恢复与回环网络策略验证通过。
- 得到大脑重新连接和 AI 模型连接需要在用户重新填写 Key 后做最终人工确认（用户此前已在 2.0.1 上确认过连接与采集成功）。
- 版本 2.0.2 已使用长期发布密钥签名，后续正式版可以覆盖安装，不再需要卸载。
