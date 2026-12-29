# 今日大脑 · 第三方组件与许可说明

今日大脑应用代码以 MIT 许可证发布，见仓库根目录 [LICENSE](../../LICENSE)。应用和构建过程中使用或附带以下第三方组件；各组件的版权和许可归其作者所有。

## 应用安装包内附带的运行时

| 组件 | 版本/来源 | 许可 | 项目 |
| --- | --- | --- | --- |
| Chaquopy | 17.2.0 | MIT | <https://github.com/chaquo/chaquopy> |
| CPython | 3.12 | PSF License 2.0 | <https://docs.python.org/3/license.html> |
| OpenSSL | Chaquopy 运行时附带 | Apache License 2.0（OpenSSL 3.x） | <https://www.openssl.org/source/license.html> |
| SQLite | Chaquopy 运行时附带 | Public Domain | <https://www.sqlite.org/copyright.html> |
| libffi | Chaquopy 运行时附带 | MIT | <https://github.com/libffi/libffi> |
| zlib | Chaquopy 运行时附带 | zlib License | <https://zlib.net/zlib_license.html> |
| bzip2 | Chaquopy 运行时附带 | bzip2 License（BSD 风格） | <https://sourceware.org/bzip2/> |
| XZ Utils / liblzma | Chaquopy 运行时附带 | Public Domain / 0BSD | <https://tukaani.org/xz/> |
| tzdata | Python 包 | Apache License 2.0 | <https://github.com/python/tzdata> |
| AndroidX WorkManager | 2.9.1 | Apache License 2.0 | <https://developer.android.com/jetpack/androidx/releases/work> |
| AndroidX DocumentFile | 1.0.1 | Apache License 2.0 | <https://developer.android.com/jetpack/androidx/releases/documentfile> |
| Kotlin 标准库 | 随 AndroidX 库带入 | Apache License 2.0 | <https://kotlinlang.org/> |

## 仅在源码后台 / 插件环境中使用的依赖

| 组件 | 许可 | 项目 |
| --- | --- | --- |
| PyYAML | MIT | <https://pyyaml.org/> |
| zstandard | BSD 3-Clause | <https://github.com/indygreg/python-zstandard> |

## 构建和 CI 工具（不随安装包分发）

- Android Gradle Plugin 8.9.2、Gradle 8.13、Android SDK Build-Tools 36：Apache License 2.0；
- Chaquopy Gradle 插件 17.2.0：MIT；
- GitHub Actions 使用的官方 actions：MIT 或其他开放源代码许可，详见各 action 仓库。

## 说明

- 以上为应用中实际使用或声明的主要组件；传递依赖可能包含其他开源组件，其许可随对应的 Maven 包 / Python 包元数据提供。
- 各组件的完整许可文本可从上面的项目链接获取；如果某个许可要求随分发附带声明，请保留本文件和仓库根目录的 LICENSE。
- 本项目没有使用第三方字体、图标库或广告/统计 SDK。
