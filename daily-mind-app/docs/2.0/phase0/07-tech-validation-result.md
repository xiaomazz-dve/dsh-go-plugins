# 阶段 0 技术验证结果（Gradle + Chaquopy 构建探针）

> 日期：2026-12-28　主负责人：lead。本文件记录阶段 0 闸门 G1（构建验证）的实际结果，供后续决策。

## 1. 做了什么

- 用最小工程（独立包名 `com.xiaomazz.dmspike`，arm64-v8a，minSdk 26）验证 **Gradle 8.13 + AGP 8.9.2 + Chaquopy 17.2 + Python 3.12 + compileSdk 36** 在本机（vivo Android 16 上的 Ubuntu arm64）能否构建。
- 下载了 Gradle 8.13；用现有 toolchain（`platform-36` + `build-tools 36.0.0`）组装了 SDK；装了一个极简 `MainActivity` + `hello.py`（验证 Python 版本/时区/fcntl/sqlite3/sha1）。

## 2. 结果

**Chaquopy 嵌入 Python 的路线基本可行**：构建在「资源链接」这一步之前全部成功，包括

- Java 编译通过；
- Python 源码/资产打包通过；
- Python 运行时原生库（`libpython3.12.so`、`libsqlite3_*.so`、`libssl_*.so`、`libcrypto_*.so`、`libchaquopy_java.so`）成功合并进 APK。

**唯一失败点：`aapt2` 资源链接**（`processDebugResources`）。

## 3. 根因（已实测确认）

1. Google 的 AGP 从 Maven 下载的 `aapt2` 是 **x86_64 Linux** 二进制（ELF `e_machine=0x3e`），在 arm64 手机上无法执行（报 `Syntax error: "(" unexpected`）。
2. 系统自带的 arm64 `aapt2`（Debian 2.19，`e_machine=0xb7`）能运行，但**读不了 API-36 的框架 `android.jar` 资源表**（`RES_TABLE_TYPE_TYPE entry offsets overlap`）。
3. 尝试用 `qemu-x86_64-static` 运行 x86_64 的 aapt2，但缺少 x86_64 运行库（`/lib64/ld-linux-x86-64.so.2`），且本机 apt 的 `ports.ubuntu.com` 只提供 arm64 包、装不了 `libc6:amd64`（404）。

**结论：在 arm64 手机上无法完成「面向现代 Android（API 34+）的 APK 资源链接」；最终 APK 必须在 x86_64 环境构建。**

## 4. 建议

1. **把最终 APK 构建放到 x86_64 环境**——首选 GitHub Actions（`ubuntu-latest`），这同时满足公开发布所需的「可复现构建」（原 G10）。手机只负责 `make test`（Python/JS 迭代）和安装 CI 产出的 APK。
2. 手机端迭代仍可继续：后端/前端逻辑改动用 `make test` 验证；只有「需要出新 APK」时才走 CI。
3. 需要补齐：把 Gradle 工程并入仓库、加 `.github/workflows` 构建 APK（签名走 secrets）、以及 **GitHub 推送权限**（当前本机 CLI 未配置 GitHub 凭据，之前用手机浏览器操作）。

## 5. 结论

- 阶段 0 闸门 **G1（手机本机构建）判定：不通过**，原因不是 Chaquopy/Python 不行，而是 Google 未提供 arm64 Linux `aapt2`。
- 这不影响整体路线：**方案 A（Chaquopy 嵌 Python）成立**，只是「构建机器」从手机换成 x86_64 CI/PC。
- 待办：用户确认「构建走 CI」后，由主负责人把 spike 工程并入仓库并补齐 CI；在 CI 产出首个测试 APK 后，回到手机安装验证 G2/G3（Python 实际运行）。

## 6. 真机验证结果（2026-12-28 补充）

- 云端 CI（GitHub Actions `ubuntu-latest` x86_64）已成功构建 `app-debug.apk`（约 22 MB，arm64），并推送到手机安装（独立包名 `com.xiaomazz.dmspike`，不覆盖现有 App）。
- 手机启动该 APK 后，**Python 3.12 已在 App 内成功运行**：Java → Chaquopy → Python 模块调用链路走通，返回的是 Python 的 `PyException`（说明解释器、JNI 桥、模块调用都正常）。
- 唯一报错：`ZoneInfoNotFoundError: No time zone found with key Asia/Shanghai`——即 Android 内嵌 Python 缺少时区数据库 `tzdata`（正是架构评审 R2 预判的点）。
- 结论：**方案 A 的“把 Python 塞进 APK”在真机验证成立**；阶段 0 关键闸门 G2 通过。修复项：给 Chaquopy 安装 `tzdata`（或在后端对 `Asia/Shanghai` 用 `timezone(timedelta(hours=8))` 兜底），属小改动，进入阶段 1 一并处理。
