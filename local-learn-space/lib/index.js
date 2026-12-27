import path from 'node:path'
import {
  isSkeletonPlan,
  journalLines,
  learningRoot,
  listCourses,
  readNodeNote,
} from './learn.js'
import { courseView, homeView, nodeView } from './view.js'

export const name = 'local-learn-space'

/** 面板里选中的课程/节点，按会话保存在内存里；引擎重启后回到课程列表。 */
const selections = new Map()

function keyOf(scope) {
  return scope?.sessionId || '__global__'
}

function selectionOf(scope) {
  return selections.get(keyOf(scope)) || {}
}

function setSelection(scope, value) {
  selections.set(keyOf(scope), value || {})
}

function argOf(event, key) {
  const v = event?.value
  if (!v || typeof v !== 'object') return undefined
  if (v[key] !== undefined) return v[key]
  if (v.value && typeof v.value === 'object' && v.value[key] !== undefined) return v.value[key]
  return undefined
}

function currentState(scope) {
  const root = learningRoot()
  const courses = listCourses(root)
  const sel = selectionOf(scope)
  const course = sel.topic ? (courses.find(c => c.name === sel.topic) || null) : null
  const node = course && sel.nodeId ? (course.nodes.find(n => n.id === sel.nodeId) || null) : null
  return { root, courses, sel, course, node }
}

function continuePrompt(course, node, root) {
  if (node) {
    return `请用 teach 的方法教我《${course.name}》里的节点「${node.label}」。学习方式优先看视频：先找 1–2 个最值得看的视频（搜索 B站/YouTube 等，给出标题、链接、时长和看哪几段），我确认后再按「看视频 → 复述或做小练习 → 写笔记」来学；先按流程把笔记草稿写入 curriculum/${course.name}/notes/<节点>.md，再讲解并出 quiz；资料在 materials/${course.name}/。`
  }
  if (isSkeletonPlan(course.nodes)) {
    const source = course.materials.length
      ? `资料在 materials/${course.name}/（${course.materials.join('、')}）`
      : `资料在 ${path.join(root, 'materials', course.name)}/`
    return `用 teach 开始学 ${course.name}。学习目标：${course.goal || '系统学会并产出可展示的作品'}。学习方式优先看视频：制定计划时每个节点先给 1–2 个视频资源（标题、链接、时长和看哪几段）。${source}。只开 6 个月计划的第一阶段（AI 编程工具 + Python 最低限度），不要一次铺开全部六个月。`
  }
  return `继续学习《${course.name}》。先调用 learn_guide 和 learn_status，读取 curriculum/${course.name}/plan.md，按 teach 流程接着学下一个节点，学习方式优先看视频（每个节点先给 1–2 个视频，标题、链接、时长和看哪几段）；资料在 materials/${course.name}/。`
}

function shorten(text, max) {
  const s = String(text ?? '')
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    ctx.dshGo.strip('learn-strip', (scope, emit) => {
      const tick = () => {
        try {
          const root = learningRoot()
          const courses = listCourses(root)
          if (!courses.length) {
            emit({ text: '学习空间 · 还没有课程', icon: 'school' })
            return
          }
          const sel = selectionOf(scope)
          const course = courses.find(c => c.name === sel.topic) || courses[0]
          const done = course.counts.done || 0
          const total = course.nodes.length
          const label = shorten(course.name, 8)
          emit({
            text: shorten(`${label} ${done}/${total}`, 24),
            icon: 'school',
            tone: total > 0 && done === total ? 'good' : undefined,
          })
        } catch {
          emit({ text: '学习空间', icon: 'school' })
        }
      }
      tick()
      const timer = setInterval(tick, 30000)
      return () => clearInterval(timer)
    })

    ctx.dshGo.panel('learn', {
      view: (scope) => {
        const state = currentState(scope)
        if (state.node) {
          return nodeView(state.course, state.node, readNodeNote(state.root, state.course.name, state.node))
        }
        if (state.course) return courseView(state.course)
        return homeView(state.courses, journalLines(state.root, 5))
      },
      data: (scope, emit) => {
        emit({ refreshedAt: Date.now() })
        return () => {}
      },
      actions: {
        openTopic: (scope, event) => {
          const topic = String(argOf(event, 'topic') || '')
          const course = listCourses(learningRoot()).find(c => c.name === topic)
          if (!course) return { toast: '找不到这门课' }
          setSelection(scope, { topic, nodeId: null })
          return { type: 'refresh', id: 'learn' }
        },
        openNode: (scope, event) => {
          const topic = String(argOf(event, 'topic') || '')
          const nodeId = String(argOf(event, 'nodeId') || '')
          const course = listCourses(learningRoot()).find(c => c.name === topic)
          if (!course) return { toast: '找不到这门课' }
          if (!course.nodes.some(n => n.id === nodeId)) return { toast: '找不到这一节' }
          setSelection(scope, { topic, nodeId })
          return { type: 'refresh', id: 'learn' }
        },
        backCourse: (scope) => {
          const sel = selectionOf(scope)
          setSelection(scope, { topic: sel.topic, nodeId: null })
          return { type: 'refresh', id: 'learn' }
        },
        home: (scope) => {
          setSelection(scope, {})
          return { type: 'refresh', id: 'learn' }
        },
        refresh: () => ({ type: 'refresh', id: 'learn' }),
        startFirst: () => [
          {
            type: 'insert',
            text: '用 teach 开始学 AI应用开发。资料在 materials/AI应用开发/（6个月学习计划.md）。学习方式优先看视频：每个节点先给 1–2 个视频资源（标题、链接、时长和看哪几段）。只开 6 个月计划的第一阶段（AI 编程工具 + Python 最低限度），不要一次铺开全部六个月。',
          },
          { type: 'toast', text: '已放进输入框，确认后发送' },
        ],
        continue: (scope) => {
          const state = currentState(scope)
          if (!state.course) return { toast: '先打开一门课' }
          return [
            { type: 'insert', text: continuePrompt(state.course, null, state.root).slice(0, 2000) },
            { type: 'toast', text: '已放进输入框，确认后发送' },
          ]
        },
        studyNode: (scope) => {
          const state = currentState(scope)
          if (!state.course || !state.node) return { toast: '先打开一个节点' }
          return [
            { type: 'insert', text: continuePrompt(state.course, state.node, state.root).slice(0, 2000) },
            { type: 'toast', text: '已放进输入框，确认后发送' },
          ]
        },
        copyNote: (scope) => {
          const state = currentState(scope)
          if (!state.course || !state.node) return { toast: '先打开一个节点' }
          const note = readNodeNote(state.root, state.course.name, state.node)
          if (!note || !note.content) return { toast: '这一节还没有笔记' }
          return [
            { type: 'copy', text: note.content.slice(0, 8000) },
            { type: 'toast', text: '笔记已复制' },
          ]
        },
      },
    })
  })
}
