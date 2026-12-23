import { isSkeletonPlan } from './learn.js'

const STATUS_TEXT = { done: '已确认', doing: '进行中', warn: '待修复', todo: '未学' }
const STATUS_ICON = { done: 'check', doing: 'play', warn: 'warning', todo: 'todo' }
const STATUS_TONE = { done: 'good', doing: 'info', warn: 'warn', todo: 'muted' }
const MAX_NOTE_CHARS = 14000

function heading(text) {
  return {
    type: 'text',
    text,
    tone: 'muted',
    style: { size: 'caption', weight: 'semibold', color: 'gray' },
  }
}

function depsOf(course, node) {
  const names = []
  for (const [from, to] of course.edges) {
    if (to !== node.id) continue
    const dep = course.nodes.find(n => n.id === from)
    names.push(dep?.label || from)
  }
  return names
}

function progressOf(course) {
  const total = course.nodes.length
  const done = course.counts.done || 0
  return { total, done, pct: total > 0 ? Math.round((done / total) * 100) : 0 }
}

function planStatus(course) {
  if (isSkeletonPlan(course.nodes)) return { label: '待摸底', note: '还没有生成课程依赖图，先在对话里开始学习。' }
  return { label: '已规划', note: '' }
}

export function homeView(courses, journal = []) {
  const children = [
    {
      type: 'text',
      text: '教学和 quiz 在对话里进行，这里看进度、笔记、错题和学习记录。',
      tone: 'muted',
      style: { size: 'caption' },
    },
  ]

  if (!courses.length) {
    children.push({
      type: 'emptyState',
      title: '还没有课程',
      message: '在对话里说「用 teach 开始学 AI应用开发」',
      icon: 'school',
      action: { label: '放入开课话术', action: 'startFirst' },
    })
    return { v: 2, type: 'stack', title: '学习空间', accent: 'app', children }
  }

  children.push(heading('课程'))
  children.push({
    type: 'list',
    items: courses.map(course => {
      const p = progressOf(course)
      const st = planStatus(course)
      return {
        title: course.name,
        subtitle: `${st.label} · 已确认 ${p.done}/${p.total} · 笔记 ${course.noteCount} · 错题 ${course.mistakes.length}`,
        trailing: `${p.pct}%`,
        icon: 'school',
        tone: p.total > 0 && p.done === p.total ? 'good' : undefined,
        action: { id: 'openTopic', args: { topic: course.name } },
      }
    }),
  })

  children.push({
    type: 'text',
    text: '点课程看节点清单，点节点看教学笔记。',
    tone: 'muted',
    style: { size: 'caption' },
  })

  if (journal.length) {
    children.push(heading('最近学习'))
    children.push({
      type: 'list',
      items: journal.map(line => ({ title: line, icon: 'note' })),
    })
  }

  children.push({
    type: 'actions',
    items: [
      { label: '刷新', action: 'refresh' },
    ],
  })
  return { v: 2, type: 'stack', title: '学习空间', accent: 'app', children }
}

export function courseView(course) {
  const p = progressOf(course)
  const st = planStatus(course)
  const children = [
    {
      type: 'actions',
      items: [
        { label: '全部课程', action: 'home' },
        { label: '刷新', action: 'refresh' },
      ],
    },
    {
      type: 'text',
      text: course.goal || '还没有设定目标',
    },
    {
      type: 'progress',
      value: p.done,
      max: p.total,
      label: `已确认 ${p.done}/${p.total}`,
      caption: `${p.pct}%`,
      tone: p.total > 0 && p.done === p.total ? 'good' : undefined,
    },
  ]

  if (st.note) children.push({ type: 'callout', text: st.note, tone: 'info' })

  children.push({
    type: 'text',
    text: `笔记 ${course.noteCount} · 错题 ${course.mistakes.length} · 学习记录 ${course.studyLog.length}${course.materials.length ? ` · 资料 ${course.materials.length}` : ''}`,
    tone: 'muted',
    style: { size: 'caption' },
  })

  children.push(heading('知识点（按依赖顺序）'))
  children.push({
    type: 'list',
    items: course.nodes.map(node => {
      const deps = depsOf(course, node)
      return {
        title: node.label,
        subtitle: deps.length ? `前置：${deps.join('、')}` : '无前置',
        trailing: STATUS_TEXT[node.status] || node.status,
        icon: STATUS_ICON[node.status] || 'todo',
        tone: STATUS_TONE[node.status] || 'muted',
        action: { id: 'openNode', args: { topic: course.name, nodeId: node.id } },
      }
    }),
  })

  children.push({
    type: 'actions',
    items: [
      {
        label: isSkeletonPlan(course.nodes) ? '开始学习' : '继续学习',
        action: 'continue',
      },
      { label: '刷新', action: 'refresh' },
    ],
  })

  if (course.materials.length) {
    children.push({
      type: 'text',
      text: `资料：${course.materials.join('、')}`,
      tone: 'muted',
      style: { size: 'caption' },
    })
  }

  if (course.mistakes.length) {
    children.push({
      type: 'collapsible',
      label: `错题本（${course.mistakes.length}）`,
      children: [
        {
          type: 'list',
          items: course.mistakes.slice(-8).reverse().map(m => ({
            title: m.question,
            subtitle: [m.kind, m.date].filter(Boolean).join(' · ') || '未分类',
            icon: 'warning',
            tone: 'warn',
          })),
        },
      ],
    })
  }

  if (course.studyLog.length) {
    children.push({
      type: 'collapsible',
      label: `学习记录（${course.studyLog.length}）`,
      children: [
        {
          type: 'list',
          items: course.studyLog.slice(0, 6).map(entry => ({
            title: `${entry.date} · ${entry.node}`,
            subtitle: [entry.summary, entry.mastery].filter(Boolean).join(' · ') || '已记录',
            icon: 'note',
          })),
        },
      ],
    })
  }

  return { v: 2, type: 'stack', title: course.name, accent: 'app', children }
}

export function nodeView(course, node, note) {
  const deps = depsOf(course, node)
  const children = [
    {
      type: 'actions',
      items: [
        { label: '返回课程', action: 'backCourse' },
        { label: '刷新', action: 'refresh' },
      ],
    },
    {
      type: 'text',
      text: node.label,
      style: { size: 'title', weight: 'bold' },
    },
    {
      type: 'text',
      text: `状态：${STATUS_TEXT[node.status] || node.status}${deps.length ? ` · 前置：${deps.join('、')}` : ''}`,
      tone: 'muted',
      style: { size: 'caption' },
    },
  ]

  if (note && note.content) {
    const clipped = note.content.length > MAX_NOTE_CHARS
    children.push({
      type: 'text',
      text: clipped ? `${note.content.slice(0, MAX_NOTE_CHARS)}\n\n…（笔记较长，已截断；完整内容可到手机存储里查看）` : note.content,
    })
  } else {
    children.push({
      type: 'callout',
      text: '这个节点还没有教学笔记。开始学这一节时，老师会先把笔记草稿写到这里。',
      tone: 'info',
    })
  }

  const actions = [
    { label: '学这一节', action: 'studyNode' },
  ]
  if (note && note.content) actions.push({ label: '复制笔记', action: 'copyNote' })
  children.push({ type: 'actions', items: actions })

  return { v: 2, type: 'stack', title: node.label, accent: 'app', children }
}
