# 每日大脑 · 独立安卓应用

把「每日大脑」从 DSH Go 插件面板搬到安卓主屏幕的独立应用。应用本身只负责界面和系统入口，数据、模型调用与采集仍由本机已有的 Python 后台完成；两者读写同一个数据目录，所以收件库、历史日报、周报、月报和回顾状态都会保留。

## 结构

- **安卓 APK**（`android/`）：一个 WebView 壳，打开 `http://127.0.0.1:8790/app/`；带主屏幕启动图标、`text/plain` 系统分享入口和「添加到主屏幕」按钮。
- **Web 界面**（`../local-daily-mind/backend/app/`）：由 Python 后台直接托管，手机竖屏优先，底部四个入口：
  1. **今日**：今天的总结、最多 3 条亮点、最多 3 条回顾、来源采集失败提示；
  2. **收件箱**：原文、搜索、按来源筛选；点开单条记录可以做深入思考；
  3. **报告**：日报、周报、月报，可按日期翻看和生成；
  4. **行动**：待办、想学的主题、学习计划；可完成、推迟、置顶，学习计划确认后才保存。
- **Python 后台**（`../local-daily-mind/backend/daily_mind.py`）：沿用原有采集、去重、日报、周报、月报、学习空间衔接，并新增应用自有模型配置、深入思考、学习主题/学习计划和供界面使用的接口。

## 安装与运行

1. 后台仍由 DSH Go 里的 Python 进程运行（`127.0.0.1:8790`）。打开 DSH Go 后，后台会由插件或原启动脚本保持运行。
2. 安装 APK：

   ```sh
   adb install -r dist/dailymind.apk
   ```

3. 在手机桌面或应用列表打开「每日大脑」。首次打开若后台还没启动，会看到提示页，并每 5 秒自动重试；提示页上可以直接点「打开 DSH Go 启动后台」。
4. 如果桌面没有自动出现图标，在应用右上角齿轮里点最下方的「添加到主屏幕」，按系统提示确认。
5. 在应用右上角齿轮里配置模型：
   - 检测到本机 DSH 已登录时，自动优先复用 DSH 账号，不必再填 Key；
   - 也可以填写任意 OpenAI 兼容接口地址、模型名和 API Key（仅保存在手机本地 `~/.dsh/daily-mind-model.json`，权限 600，不写进仓库，接口只返回掩码）；
   - 「保存并测试」会发一条很短的测试请求。
6. 在系统里对文字使用「分享」→「每日大脑」，即可把正在看的内容存进收件库；应用右上角「＋」也可以手动记一条。

## 本地构建 APK

需要 Linux、JDK、Android SDK 的 `build-tools`（提供 `d8.jar`）和 `android.jar`。脚本默认使用：

- 资源编译：`/usr/bin/aapt2` 与 API 23 的 `android.jar`（兼容 Debian 的 aapt2）；
- Java/DEX：`toolchain/android-36/android.jar` 与 `toolchain/android-16/lib/d8.jar`。

```sh
mkdir -p toolchain && cd toolchain
# 解压官方 platform-36_r02.zip 到 android-36/，build-tools_r36_linux.zip 到 android-16/
cd ..
DAILY_MIND_KEYSTORE=~/.dsh/dailymind-app.keystore \
DAILY_MIND_KEYPASS=~/.dsh/dailymind-app.keystore.pass \
bash build_apk.sh
```

`build_apk.sh` 会签名并校验，输出 `dist/dailymind.apk`。签名文件与密码只在本机，不提交。

## 离线语音（内置语音包）

2.0 起内置离线中文语音（[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) + `vits-icefall-zh-aishell3` 多说话人，约 175 发音人、8kHz 电话级），不联网、不产生 API 费用；合成失败或模型没加载好时自动回退系统 TextToSpeech。

- 引擎依赖：JitPack 的 `com.github.k2-fsa:sherpa-onnx`（仅 arm64-v8a）；模型文件不进 git，在构建前下载解压到 `app/src/main/assets/tts/`（`model.onnx` / `lexicon.txt` / `tokens.txt` / `phone.fst` / `date.fst` / `number.fst`）。
- 本地构建（Gradle）前先拉取模型：

  ```sh
  bash fetch_tts_model.sh   # 或 CI 已在 build-apk.yml 里自动执行
  gradle --no-daemon assembleDebug
  ```

- 内置 4 个推荐音色（温柔女声 / 知性女声 / 沉稳男声 / 元气男声），设置页可逐个「试听」后切换；音色的发音人 id 见 `OfflineTtsEngine.java` 顶部常量，真机试听确认后如需调整直接改那两行常量。
- 首次使用会把模型从 assets 拷到应用私有目录（约 30MB，后台线程完成），之后复用；「停止播报」对离线与系统语音都生效。

> 说明：`build_apk.sh` 是旧的手工 aapt2/javac 构建（构建 `android/` 目录），不含 sherpa-onnx / Chaquopy 依赖；离线语音只能走 Gradle 构建（`daily-mind-app` 的 `app` 模块，CI 用的就是这条）。

## 数据与隐私

- 数据目录保持 `DAILY_MIND_DIR`（默认 `/sdcard/Download/DSH-Go/DailyMind`）：
  - 原有：`config.json`、`inbox.jsonl`、`daily/`、`weekly/`、`replies/`、`actions.json`、`status.json`；
  - 新增：`thinking/<itemId>.json`（深入思考记录）、`topics.json`（想学的主题）、`plans/<id>.json`（已确认保存的学习计划）。
- 只有生成总结、报告、学习计划或深入思考时，才把相关记录文本发给已配置的模型；分享和手动记录不会调用模型。
- 不自动发送消息；学习计划先出草稿，点「确认保存」才写入；误识别/删除等操作有确认步骤。
- 收件库、日报和历史回顾状态与插件共用同一套文件；应用与插件都可以继续使用。
- 对话框采集：DSH Go、DeepSeek、Grok 会把每个当天活跃的对话完整保存（【用户】/【助手】双方），旧版仅提问记录保留但标记并入对话，不重复进入总结。
- 模型 Key 的保存位置不在仓库，也不在共享下载目录；接口不会返回明文。
- 抖音采集源保持移除状态，历史收件库里的抖音记录仅作为历史数据展示，不会重新启用采集。

## 与插件的关系

`local-daily-mind` 原生插件继续保留，负责把 DSH Go 里的对话和想法送进同一个收件库；日常查看、总结、报告、待办、学习计划和深入思考在独立应用里完成。插件面板与独立应用读写同一份后台接口和数据文件，`actions.json` 的键格式与插件完全兼容。

## 已知限制

- APK 依赖本机 DSH Go 的 Ubuntu/Python 后台进程；DSH Go 完全退出时应用会显示后台未就绪提示页。
- 自动采集沿用原有各来源适配器（DSH Go、得到大脑、DeepSeek、Grok），仍受各类 App 版本和虚拟屏稳定性影响；自动采集不可用时，分享和手动记录照常工作。
- 模型失败时，日报会按来源列出原始记录，周报/月报会按来源列出条目，学习计划会显示生成失败并展示参考的原始记录。
