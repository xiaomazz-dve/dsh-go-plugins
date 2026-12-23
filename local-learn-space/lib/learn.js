import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export const DEFAULT_ROOT = '/sdcard/Download/DSH-Go/learning-space'

const CLASS_STATUS = { done: 'done', doing: 'doing', warn: 'warn', todo: 'todo' }

function unquote(s) {
  s = String(s).trim()
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1)
  }
  return s
}

function learningBlock(text) {
  const lines = String(text).split(/\r?\n/)
  const starts = []
  lines.forEach((line, i) => { if (/^-\s/.test(line)) starts.push(i) })
  starts.push(lines.length)
  for (let k = 0; k + 1 < starts.length; k++) {
    const block = lines.slice(starts[k], starts[k + 1]).join('\n')
    if (/^\s*(?:-\s*)?id:\s*['"]?learning-space['"]?\s*$/m.test(block)) return block
  }
  return ''
}

/**
 * 数据根目录与 Web 版 dsh-learn-space 保持一致：
 * 环境变量 DSH_LEARN_SPACE_ROOT > profile 的 cordis.patch.yml > 默认手机存储目录。
 */
export function learningRoot() {
  const env = process.env.DSH_LEARN_SPACE_ROOT
  if (env) return env
  try {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const profile = process.env.DSH_PROFILE || 'web'
    const text = readFileSync(path.join(home, 'profiles', profile, 'cordis.patch.yml'), 'utf8')
    const block = learningBlock(text)
    const m = /^\s*root:\s*(.+?)\s*(?:#.*)?$/m.exec(block)
    if (m) return unquote(m[1])
  } catch { /* 没有 profile 配置时退回默认目录 */ }
  return DEFAULT_ROOT
}

export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  const fm = {}
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^(topic|goal):\s*(.*)$/.exec(line)
      if (kv) fm[kv[1]] = kv[2]
    }
  }
  return fm
}

/** 解析 plan.md：mermaid 节点/边 + checkbox 状态（与 dsh-learn-space 保持一致） */
export function parsePlan(text) {
  const fm = parseFrontmatter(text)
  const nodes = []
  const edges = []
  const order = []
  const mermaid = /```mermaid([\s\S]*?)```/.exec(text)
  const idDef = s => {
    const def = /^\s*([^\[\]:"'\s]+)\s*(?:\["([^"]*)"\]|\[([^\]]*)\])?\s*(?:::+(\w+))?\s*$/.exec(s)
    if (!def) return null
    const label = def[2] !== undefined ? def[2] : def[3] !== undefined ? def[3].trim() : undefined
    return { id: def[1].trim(), label: label || undefined, cls: def[4] }
  }
  const pushNode = (id, label, cls) => {
    if (!id) return
    let n = nodes.find(x => x.id === id)
    if (!n) { n = { id, label: label || id, status: 'todo' }; nodes.push(n) }
    if (label) n.label = label
    if (cls && CLASS_STATUS[cls]) n.status = cls
  }
  if (mermaid) {
    for (const raw of mermaid[1].split(/\r?\n/)) {
      const line = raw.trim()
      if (line.includes('-->')) {
        const parts = line.split('-->').map(idDef).filter(Boolean)
        for (const p of parts) pushNode(p.id, p.label, p.cls)
        for (let i = 0; i + 1 < parts.length; i++) edges.push([parts[i].id, parts[i + 1].id])
      } else {
        if (/^(end|subgraph|direction|style|linkStyle|classDef|class|click)\b/.test(line)) continue
        const def = idDef(line)
        if (def) pushNode(def.id, def.label, def.cls)
      }
    }
  }
  const norm = s => String(s).replace(/<br\s*\/?>/gi, ' ').replace(/[\s\u3000（）()：:、，,。.\-—_]/g, '')
  const cbStatus = {}
  for (const m of text.matchAll(/^- \[([ x~!])\] (.+)$/gm)) {
    const st = m[1] === 'x' ? 'done' : m[1] === '~' ? 'doing' : m[1] === '!' ? 'warn' : 'todo'
    order.push(m[2])
    cbStatus[m[2]] = st
  }
  for (const n of nodes) {
    let st, key
    if (cbStatus[n.label] !== undefined) { st = cbStatus[n.label]; key = n.label }
    else {
      const idKey = Object.keys(cbStatus).find(k =>
        new RegExp(`^${n.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s：:]`).test(k))
      if (idKey) { st = cbStatus[idKey]; key = idKey }
      else if (n.label) {
        const nl = norm(n.label)
        const cands = Object.keys(cbStatus)
          .filter(k => { const nk = norm(k); return nk !== '' && nl !== '' && (nk.startsWith(nl) || nl.startsWith(nk)) })
          .sort((a, b) => norm(b).length - norm(a).length)
        if (cands.length) { st = cbStatus[cands[0]]; key = cands[0] }
      }
      if (st === undefined && n.label) {
        const lead = s => String(s || '').split(/[：:—–]/)[0].replace(/[\s\u3000]/g, '')
        const want = lead(n.label)
        const found = want ? Object.keys(cbStatus).find(k => lead(k) === want) : ''
        if (found) { st = cbStatus[found]; key = found }
      }
    }
    if (st !== undefined) n.status = st
    if (key !== undefined) n.checkbox = key
  }
  const counts = { done: 0, doing: 0, warn: 0, todo: 0 }
  for (const n of nodes) counts[n.status] = (counts[n.status] || 0) + 1
  return { topic: fm.topic || '', goal: fm.goal || '', nodes, edges, order, counts }
}

export function isSkeletonPlan(nodes) {
  if (!Array.isArray(nodes) || nodes.length !== 2) return false
  const labels = new Set(nodes.map(n => n.label))
  return labels.has('无条件真理') && labels.has('目标')
}

export function parseMistakes(text) {
  const lines = String(text || '').split(/\r?\n/)
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^- \*\*(.+?)\*\*(?:\s*·\s*([^·\n]+))?(?:\s*·\s*(\d{4}-\d{2}-\d{2}))?\s*$/.exec(lines[i])
    if (!m) continue
    let explanation = ''
    if (lines[i + 1] && /^\s*解析：/.test(lines[i + 1])) explanation = lines[i + 1].replace(/^\s*解析：\s*/, '').trim()
    out.push({
      question: m[1],
      kind: (m[2] || '').trim(),
      date: m[3] || '',
      explanation,
    })
  }
  return out
}

export function parseStudyLog(text) {
  const entries = []
  for (const b of String(text || '').split(/(?=^## )/m)) {
    const head = /^## (\d{4}-\d{2}-\d{2}) · (.+?)\s*$/m.exec(b)
    if (!head) continue
    const pick = re => { const m = re.exec(b); return m ? m[1].trim() : '' }
    entries.push({
      date: head[1],
      node: head[2],
      summary: pick(/^- 要点：(.*)$/m),
      mastery: pick(/^- 掌握：(.*)$/m),
    })
  }
  return entries
}

export function stripFrontmatter(text) {
  return String(text || '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim()
}

export function matchNoteFile(files, node, id) {
  const raw = String(node || '')
  const stem = n => n.replace(/\.md$/i, '')
  const norm = s => s.replace(/[\s\u3000（）()：:、，,。.\-—_/\\]/g, '')
  const exact = files.find(f =>
    stem(f) === raw
    || stem(f) === raw.replace(/[\\/:*?"<>|]/g, '-')
    || norm(stem(f)) === norm(raw))
  if (exact) return exact
  if (id) {
    const byId = files.find(f => stem(f) === id || norm(stem(f)) === norm(String(id)))
    if (byId) return byId
  }
  const lead = raw.split(/[：:—–]/)[0].trim()
  if (!lead || lead === raw.trim()) return null
  return files.find(f => stem(f) === lead || norm(stem(f)) === norm(lead)) || null
}

function noteFiles(root, topic) {
  try {
    return readdirSync(path.join(root, 'curriculum', topic, 'notes')).filter(f => f.endsWith('.md'))
  } catch { return [] }
}

function materialFiles(root, topic) {
  try {
    return readdirSync(path.join(root, 'materials', topic), { withFileTypes: true })
      .filter(e => e.isFile())
      .map(e => e.name)
      .sort((a, b) => a.localeCompare(b, 'zh'))
  } catch { return [] }
}

export function loadCourse(root, name) {
  const dir = path.join(root, 'curriculum', name)
  let planText
  let mtime = 0
  try {
    planText = readFileSync(path.join(dir, 'plan.md'), 'utf8')
    mtime = statSync(path.join(dir, 'plan.md')).mtimeMs
  } catch { return null }
  const plan = parsePlan(planText)
  let mistakes = []
  try { mistakes = parseMistakes(readFileSync(path.join(dir, 'mistakes.md'), 'utf8')) } catch { /* 没有错题本 */ }
  let studyLog = []
  try { studyLog = parseStudyLog(readFileSync(path.join(dir, 'study-log.md'), 'utf8')) } catch { /* 没有学习记录 */ }
  return {
    name,
    goal: plan.goal,
    nodes: plan.nodes,
    edges: plan.edges,
    counts: plan.counts,
    noteFiles: noteFiles(root, name),
    noteCount: noteFiles(root, name).length,
    mistakes,
    studyLog: studyLog.slice().reverse().slice(0, 50),
    materials: materialFiles(root, name),
    mtime,
  }
}

export function listCourses(root) {
  let entries = []
  try { entries = readdirSync(path.join(root, 'curriculum'), { withFileTypes: true }) } catch { return [] }
  const out = []
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('_')) continue
    const course = loadCourse(root, e.name)
    if (course) out.push(course)
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
}

export function readNodeNote(root, topic, node) {
  const files = noteFiles(root, topic)
  const file = matchNoteFile(files, node?.label, node?.id)
  if (!file) return null
  try {
    const raw = readFileSync(path.join(root, 'curriculum', topic, 'notes', file), 'utf8')
    return { file, content: stripFrontmatter(raw) }
  } catch { return null }
}

export function journalLines(root, limit = 5) {
  let files = []
  try { files = readdirSync(path.join(root, 'journal')).filter(f => f.endsWith('.md')).sort().reverse() } catch { return [] }
  const lines = []
  for (const f of files) {
    try {
      const text = readFileSync(path.join(root, 'journal', f), 'utf8')
      for (const m of text.matchAll(/^- (\d{4}-\d{2}-\d{2}[^\n]*)$/gm)) lines.push(m[1])
    } catch { /* 文件读失败就跳过 */ }
    if (lines.length >= limit) break
  }
  return lines.slice(0, limit)
}
