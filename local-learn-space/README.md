# local-learn-space

DSH Go 手机 App 的**原生学习空间面板**，配合 Cordis 插件 `dsh-learn-space` 使用：

- 教学、quiz、笔记和进度写入仍由 `dsh-learn-space` 的 `learn_*` 工具在聊天里完成。
- 本插件让手机 App 原生显示课程进度、节点、教学笔记、错题和学习记录，不再依赖 Web 侧边栏。
- 数据根目录与 `dsh-learn-space` 一致：优先读取 profile `cordis.patch.yml` 里 `learning-space` 的 `config.root`，默认 `/sdcard/Download/DSH-Go/learning-space`。

## 在哪看

输入框上方的「学习空间」状态条（如 `AI应用开发 3/12`）点一下即可打开；也可从对话详情页的「插件」页签或「全部功能」进入。

面板只读 Markdown 数据，不会修改课程；「开始学习 / 继续学习 / 学这一节」只会把话术放进输入框，不会自动发送。

派发话术按用户偏好写明「学习方式优先看视频」：每个节点先找 1–2 个视频资源（标题、链接、时长和看哪几段），再看视频 → 复述/做小练习 → 写笔记。
