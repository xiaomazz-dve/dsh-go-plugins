# 提示词教练（local-prompt-coach）

用户写好草稿后，主动点输入框旁的「教练」胶囊。插件每次只推一个最值得改的习惯，采纳只把内容放进输入框，不发送；练习记录只写本机。

## 安装位置与入口

| 项目 | 位置 |
|---|---|
| 插件目录 | `/root/.dsh/dsh-go/plugins/local-prompt-coach/` |
| 宿主半侧入口 | `lib/index.js`（`apply(ctx)`，只在 `ctx.inject(['dshGo'], …)` 里注册） |
| 实际清单 | `package.json` 的 `dshGo`（协议 `v: 1`） |
| 挂载补丁 | `cordis.patch.yml` |
| 本地记录 | `/root/.dsh/dsh-go/plugins/local-prompt-coach/settings.json`（首次点「教练」后生成；可用环境变量 `DSH_GO_PROMPT_COACH_SETTINGS` 改位置） |

安装并启用：

```sh
dsh plugin --profile web add /root/.dsh/dsh-go/plugins/local-prompt-coach
```

## 实际用了哪些 DSH Go API（以及与需求里 slot / 输入框 API 的差异）

这台手机是 DSH Go 1.9.2，原生插件桥是 0.4.0。当前版本没有 `dsh-package.json`、Manifest V2、`input.left` / `input.right`、`inputActions.insert`、`inputActions.setDraft`、`submit()`，也没有暴露选区文本。因此按当前真实协议实现：

| 需求 | 本次实现 |
|---|---|
| 输入框旁按钮 | `composer.actions`，id `coach`，显示「教练」 |
| 侧边栏面板 | 没有原生侧边栏 slot。用 `panels` 的 `chat.panel`（聊天页插件弹层）+ `session.tab` + `features`，`presentation: "sheet"`，点按后由 `{ type: "open", page: "panel:coach-panel" }` 打开 |
| 读取草稿 | `wants: ["draft"]`，App 只在用户点按时把 `scope.draft` 交给宿主 |
| 写回「加一句」 | 面板动作返回 `{ type: "insert", text }`；App 插到光标处，**永不发送** |
| 写回逻辑顺序 | 当前协议没有整段替换。返回 `{ type: "insert", text: "建议顺序：…" }`，只插入顺序骨架，不生成范文，也不会假装替换全文 |
| 选区 | 桥接只给整段草稿，没有选区字段，所以当前只分析整段草稿 |
| 撤销 | 没有恢复旧草稿的 API。采纳前原文存进 `lastDraft`，点「撤销」会把它复制到剪贴板并提示清空后粘贴恢复 |
| 市场识别 | 清单就是市场扫描用的 `package.json#dshGo`（`v: 1`、合法 slot 与 id）；本地安装不修改远端市场索引 |

没有「发送」效果可调用，所以「不自动发送」是由协议保证的。

## 六个习惯与选择规则

1. 输出格式
2. 对象范围
3. 约束条件
4. 角色/受众
5. 示例/反例
6. 逻辑顺序

检测到明显顺序问题（条件靠后、多要求没分层、轻微矛盾）时先推逻辑顺序；否则按上面顺序选第一个缺口。用户手动选的主攻习惯优先于默认顺序，但「这次不要」的冷却优先于两者。一次只返回一条习惯。

「这次不要」写入 `dismissed[习惯] = 时间戳`，冷却 24 小时；冷却期内不再优先推。`currentFocus` 为空时按触发次数自动选主攻习惯（冷却中的不参与），也可在「教练设置」面板手动选。

顶部状态行：`当前在练：<习惯> · 已采纳 N 次 · 本周少点按钮 M 次`。其中「本周少点按钮」是当前主攻习惯在本次草稿里已经做到、无需再提醒的次数（没有输入监听，不能用「没点按钮」直接计数）。

## 本地 settings.json

只存最小数据：

```json
{
  "habits": {
    "format": { "triggered": 1, "adopted": 1, "dismissed": 0 },
    "scope": { "triggered": 0, "adopted": 0, "dismissed": 0 },
    "constraints": { "triggered": 0, "adopted": 0, "dismissed": 0 },
    "role": { "triggered": 0, "adopted": 0, "dismissed": 0 },
    "examples": { "triggered": 0, "adopted": 0, "dismissed": 0 },
    "logic": { "triggered": 0, "adopted": 0, "dismissed": 0 }
  },
  "currentFocus": null,
  "lastDraft": "采纳前的草稿原文",
  "dismissed": { "format": 1797576708130 },
  "weekly": { "start": "2026-12-14", "saved": 0 },
  "lastAdopt": { "habit": "format", "at": 1797576708130 }
}
```

没有联网、没有遥测、没有复杂数据库和图表。

## 自测

```sh
node /root/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs \
  /root/.dsh/dsh-go/plugins/local-prompt-coach --load --app 1.9.2
cd /root/.dsh/dsh-go/plugins/local-prompt-coach && npm test
```

测试覆盖：含混草稿只给一个习惯、逻辑顺序优先、采纳返回 `insert` 且不返回发送类效果、撤销复制原稿、拒绝后冷却换习惯、设置主攻习惯、重启后记录仍在、面板视图合法且「还想多给一点？→」默认折叠。

一次宿主流程自测（临时 settings.json，不污染真实记录）：

1. 草稿「帮我写个周报」点「教练」，面板只推「输出格式」；建议是「加一句就行：请用 3 条要点列出，先给结论。」（2 行）。
2. 采纳返回 `insert` + `refresh` + `toast`，没有发送类效果；`settings.json` 里 `format.adopted` 变为 1，`lastDraft` 为原草稿。
3. 点「撤销」返回 `copy`，内容是「帮我写个周报」。
4. 再点一次「教练」后点「这次不要」，`format.dismissed` 变为 1，`dismissed.format` 有当前时间戳；下一次点「教练」改推「对象范围」。
5. 草稿「帮我写一封邮件，如果客户同意就尽快发」优先推「逻辑顺序」，给出 3 行「条件 → 目标 → 约束 → 格式」骨架，采纳只插入这条骨架。
