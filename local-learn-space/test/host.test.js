import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const kitRoot = process.env.DSH_GO_KIT || path.join(os.homedir(), '.dsh', 'skills', 'dsh-go-plugin', 'kit')
const kitTesting = path.join(kitRoot, 'lib', 'testing.js')
const kitView = path.join(kitRoot, 'lib', 'view-check.js')
const hasKit = fs.existsSync(kitTesting) && fs.existsSync(kitView)

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-space-host-'))
  const topic = 'AI应用开发'
  const courseDir = path.join(root, 'curriculum', topic)
  fs.mkdirSync(path.join(courseDir, 'notes'), { recursive: true })
  fs.mkdirSync(path.join(root, 'materials', topic), { recursive: true })
  fs.mkdirSync(path.join(root, 'journal'), { recursive: true })
  fs.writeFileSync(path.join(courseDir, 'plan.md'), `---
topic: ${topic}
goal: 测试第一阶段
---

\`\`\`mermaid
flowchart BT
  classDef todo fill:#fff
  a["Python 变量"]:::todo --> b["读 JSON"]:::todo
\`\`\`

## 学习顺序

- [x] Python 变量
- [ ] 读 JSON
`, 'utf8')
  fs.writeFileSync(path.join(courseDir, 'mistakes.md'),
    '# 错题本\n\n- **什么是变量** · 概念混淆 · 2026-12-21\n  解析：变量是给数据起的名字。\n', 'utf8')
  fs.writeFileSync(path.join(courseDir, 'study-log.md'),
    '# 学习记录\n\n## 2026-12-21 · Python 变量\n- 要点：变量是名字\n- 掌握：基本掌握\n', 'utf8')
  fs.writeFileSync(path.join(courseDir, 'notes', 'Python 变量.md'),
    '---\nnode: Python 变量\ndeps: \ndate: 2026-12-21\n---\n\n变量是给数据起的名字。\n', 'utf8')
  fs.writeFileSync(path.join(root, 'materials', topic, '计划.md'), '# 计划\n', 'utf8')
  fs.writeFileSync(path.join(root, 'journal', '2026-12.md'),
    '# 学习日志（2026-12）\n- 2026-12-21 · AI应用开发 · Python 变量 · 变量是名字\n', 'utf8')
  return { root, topic }
}

test('原生面板：课程列表→课程→节点笔记→放入输入框', { skip: !hasKit }, async () => {
  const { root, topic } = fixture()
  process.env.DSH_LEARN_SPACE_ROOT = root
  const { createTestHost } = await import(pathToFileURL(kitTesting).href)
  const { checkView } = await import(pathToFileURL(kitView).href)
  const plugin = await import(`${pathToFileURL(path.join(pluginDir, 'lib', 'index.js')).href}?host=1`)
  const host = createTestHost({ dir: pluginDir })
  plugin.apply(host.ctx)

  assert.deepEqual(host.registrations().panels, ['learn'])

  const scope = { sessionId: 'learn-test-1' }
  const home = await host.view('learn', scope)
  assert.equal(checkView(home.view, { budget: 'panel', lang: 'zh' }).ok, true)
  assert.match(JSON.stringify(home.view), /AI应用开发/)

  const opened = await host.invoke('learn', {
    surface: 'panel',
    action: 'openTopic',
    scope,
    value: { topic },
    locale: 'zh-CN',
  })
  assert.deepEqual(opened.effects.map(e => e.type), ['refresh'])

  const course = await host.view('learn', scope)
  assert.equal(checkView(course.view, { budget: 'panel', lang: 'zh' }).ok, true)
  assert.match(JSON.stringify(course.view), /Python 变量/)
  assert.match(JSON.stringify(course.view), /测试第一阶段/)

  const node = await host.invoke('learn', {
    surface: 'panel',
    action: 'openNode',
    scope,
    value: { topic, nodeId: 'a' },
    locale: 'zh-CN',
  })
  assert.deepEqual(node.effects.map(e => e.type), ['refresh'])

  const nodeView = await host.view('learn', scope)
  assert.equal(checkView(nodeView.view, { budget: 'panel', lang: 'zh' }).ok, true)
  assert.match(JSON.stringify(nodeView.view), /变量是给数据起的名字/)

  const copied = await host.invoke('learn', {
    surface: 'panel',
    action: 'copyNote',
    scope,
    locale: 'zh-CN',
  })
  assert.equal(copied.effects.some(e => e.type === 'copy'), true)

  const continued = await host.invoke('learn', {
    surface: 'panel',
    action: 'continue',
    scope,
    locale: 'zh-CN',
  })
  assert.equal(continued.effects.some(e => e.type === 'insert'), true)
  assert.match(continued.effects.find(e => e.type === 'insert').text, /继续学习/)
})
