import test from 'node:test'
import assert from 'node:assert/strict'
import { matchNoteFile, parseMistakes, parsePlan, parseStudyLog, stripFrontmatter } from '../lib/learn.js'

test('parsePlan reads mermaid nodes, edges and checkbox status', () => {
  const text = `---
topic: AI应用开发
goal: 第一阶段
---

\`\`\`mermaid
flowchart BT
  classDef done fill:#3E6B4F
  a["Python 变量"]:::todo --> b["读 JSON"]:::todo
\`\`\`

## 学习顺序

- [x] Python 变量
- [~] 读 JSON
`
  const plan = parsePlan(text)
  assert.equal(plan.goal, '第一阶段')
  assert.deepEqual(plan.nodes.map(n => n.label), ['Python 变量', '读 JSON'])
  assert.deepEqual(plan.edges, [['a', 'b']])
  assert.equal(plan.counts.done, 1)
  assert.equal(plan.counts.doing, 1)
})

test('parsePlan maps skeleton checkboxes', () => {
  const text = `---
topic: T
goal: G
---
\`\`\`mermaid
flowchart BT
  根节点["无条件真理"]:::todo --> 目标["目标"]:::todo
\`\`\`
## 学习顺序
- [ ] 无条件真理
- [ ] 目标
`
  const plan = parsePlan(text)
  assert.equal(plan.counts.todo, 2)
})

test('parseMistakes and study log', () => {
  const mistakes = parseMistakes('# 错题本\n\n- **什么是 Token** · 概念混淆 · 2026-12-21\n  解析：模型处理文本的最小单位\n')
  assert.equal(mistakes.length, 1)
  assert.equal(mistakes[0].kind, '概念混淆')
  assert.match(mistakes[0].explanation, /最小单位/)
  const log = parseStudyLog('# 学习记录\n\n## 2026-12-21 · 变量\n- 要点：变量是名字\n- 掌握：基本掌握\n')
  assert.equal(log.length, 1)
  assert.equal(log[0].mastery, '基本掌握')
})

test('note matching and frontmatter stripping', () => {
  assert.equal(matchNoteFile(['python-basics.md'], 'Python: 基础', 'python-basics'), 'python-basics.md')
  assert.equal(stripFrontmatter('---\nnode: x\ndeps: y\ndate: 2026-12-21\n---\n\n正文'), '正文')
})
