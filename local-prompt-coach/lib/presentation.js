import { HABITS, HABIT_BY_ID } from './habits.js'
import { effectiveFocus, totalAdopted, weeklySaved } from './state.js'

const LABELS = {
  zh: {
    title: '提示词教练',
    settingsTitle: '教练设置',
    youWrote: '你写的',
    habitHeading: '这次只练一个习惯',
    how: '具体怎么改',
    more: '还想多给一点？→',
    openDraft: '展开原文',
    adopt: '采纳，填入输入框',
    dismiss: '这次不要',
    undo: '撤销',
    ack: '知道了',
    idle: '先写好草稿，再点输入框旁的「教练」。',
    noHabit: '这次不用改',
    noIssue: '这次没有明显可补的，直接发也行。',
    adopted: '已填入输入框，未发送；撤销可复制原稿。',
    dismissed: '已记下，24 小时内不优先推它。',
    focusAuto: '自动（按触发次数）',
    focusLabel: '当前主攻习惯',
    statsLabel: '练习记录',
    habit: '习惯',
    triggered: '触发',
    adoptedCol: '采纳',
    dismissedCol: '拒绝',
    metricNote: '「本周少点按钮」= 主攻习惯这次已经做到，不用再提醒的次数。',
    storageNote: '拒绝后 24 小时内不优先推同一习惯；数据只存在本机。',
    status: (focus, adopted, saved) => `当前在练：${focus} · 已采纳 ${adopted} 次 · 本周少点按钮 ${saved} 次`,
    focusToast: (name) => `当前在练：${name}`,
    focusAutoToast: '已改为自动推荐',
  },
  en: {
    title: 'Prompt coach',
    settingsTitle: 'Coach settings',
    youWrote: 'What you wrote',
    habitHeading: 'One habit this time',
    how: 'How to fix it',
    more: 'Want a little more? →',
    openDraft: 'Show full draft',
    adopt: 'Adopt into input',
    dismiss: 'Not this time',
    undo: 'Undo',
    ack: 'Got it',
    idle: 'Write a draft, then tap Coach by the input.',
    noHabit: 'No change needed',
    noIssue: 'Nothing obvious to add. Send it as is.',
    adopted: 'Added to the input, not sent. Undo copies the original.',
    dismissed: 'Noted. This habit is deprioritized for 24 hours.',
    focusAuto: 'Auto (most frequent)',
    focusLabel: 'Current focus',
    statsLabel: 'Practice log',
    habit: 'Habit',
    triggered: 'Shown',
    adoptedCol: 'Adopted',
    dismissedCol: 'Rejected',
    metricNote: '"Taps saved this week" = checks where your focus habit already needed no reminder.',
    storageNote: 'A rejected habit is deprioritized for 24 hours. Data stays on this device.',
    status: (focus, adopted, saved) => `Focus: ${focus} · Adopted ${adopted} · Taps saved this week ${saved}`,
    focusToast: (name) => `Focus: ${name}`,
    focusAutoToast: 'Switched to auto',
  },
}

export function languageOf(caps) {
  return String(caps?.locale ?? '').toLowerCase().startsWith('en') ? 'en' : 'zh'
}

function preview(text, limit = 120) {
  const clean = String(text ?? '').replace(/\s+/gu, ' ').trim()
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean
}

function heading(text, L) {
  return {
    type: 'text',
    text,
    style: { size: 'caption', weight: 'semibold', color: 'gray' },
  }
}

export function statusLine(state, lang, now = Date.now()) {
  const L = LABELS[lang]
  const focus = effectiveFocus(state, now)
  const name = HABIT_BY_ID[focus]?.name[lang] ?? focus
  return L.status(name, totalAdopted(state), weeklySaved(state, now))
}

export function coachData({ pending, state, caps, now = Date.now() }) {
  const lang = languageOf(caps)
  const L = LABELS[lang]
  const status = statusLine(state, lang, now)
  if (!pending) {
    return { status, draftPreview: '', draftFull: '', habitLine: '', suggestion: '' }
  }

  const habit = pending.habit ? HABIT_BY_ID[pending.habit] : null
  const extension = habit ? habit.extensions[lang] : ['', '', '']
  return {
    status,
    draftPreview: preview(pending.draft),
    draftFull: pending.draft,
    habitLine: habit
      ? `${habit.name[lang]} · ${pending.reason?.[lang] ?? habit.reason[lang]}`
      : L.noHabit,
    suggestion: habit
      ? (pending.suggestion?.[lang] ?? pending.suggestion?.zh ?? '')
      : L.noIssue,
    ext1: extension[0] ?? '',
    ext2: extension[1] ?? '',
    ext3: extension[2] ?? '',
  }
}

export function coachView({ pending, caps }) {
  const lang = languageOf(caps)
  const L = LABELS[lang]
  const children = [
    {
      type: 'text',
      text: { $: 'data.status' },
      tone: 'muted',
      style: { size: 'caption' },
    },
  ]

  if (!pending) {
    children.push({ type: 'text', text: L.idle })
    return { v: 2, type: 'stack', title: L.title, accent: 'app', children }
  }

  children.push(heading(L.youWrote, L))
  children.push({ type: 'text', text: { $: 'data.draftPreview' } })
  if (String(pending.draft ?? '').length > 120) {
    children.push({
      type: 'collapsible',
      label: L.openDraft,
      children: [{ type: 'text', text: { $: 'data.draftFull' } }],
    })
  }

  children.push(heading(L.habitHeading, L))
  children.push({ type: 'text', text: { $: 'data.habitLine' } })

  children.push(heading(L.how, L))
  children.push({ type: 'text', text: { $: 'data.suggestion' } })

  if (pending.status === 'adopted') {
    children.push({ type: 'callout', text: L.adopted, tone: 'good' })
    children.push({ type: 'actions', items: [{ label: L.undo, action: 'undo' }] })
  } else if (pending.status === 'dismissed') {
    children.push({ type: 'callout', text: L.dismissed, tone: 'info' })
  } else if (!pending.habit) {
    children.push({ type: 'callout', text: L.noIssue, tone: 'info' })
    children.push({ type: 'actions', items: [{ label: L.ack, action: 'ack' }] })
  } else {
    children.push({
      type: 'actions',
      items: [
        { label: L.adopt, action: 'adopt' },
        { label: L.dismiss, action: 'dismiss' },
      ],
    })
  }

  if (pending.habit) {
    children.push({
      type: 'collapsible',
      label: L.more,
      children: [
        { type: 'text', text: { $: 'data.ext1' } },
        { type: 'text', text: { $: 'data.ext2' } },
        { type: 'text', text: { $: 'data.ext3' } },
      ],
    })
  }

  return { v: 2, type: 'stack', title: L.title, accent: 'app', children }
}

export function settingsView(state, caps) {
  const lang = languageOf(caps)
  const L = LABELS[lang]
  const options = [
    { label: L.focusAuto, value: '' },
    ...HABITS.map((habit) => ({ label: habit.name[lang], value: habit.id })),
  ]
  return {
    v: 2,
    type: 'stack',
    title: L.settingsTitle,
    accent: 'app',
    children: [
      {
        type: 'text',
        text: statusLine(state, lang),
        tone: 'muted',
        style: { size: 'caption' },
      },
      {
        type: 'text',
        text: `**${L.focusLabel}**`,
        style: { size: 'caption', weight: 'semibold', color: 'gray' },
      },
      {
        type: 'options',
        id: 'focus',
        options,
        selected: state.currentFocus ?? '',
      },
      {
        type: 'text',
        text: `**${L.statsLabel}**`,
        style: { size: 'caption', weight: 'semibold', color: 'gray' },
      },
      {
        type: 'table',
        columns: [L.habit, L.triggered, L.adoptedCol, L.dismissedCol],
        rows: HABITS.map((habit) => [
          habit.name[lang],
          state.habits[habit.id].triggered,
          state.habits[habit.id].adopted,
          state.habits[habit.id].dismissed,
        ]),
      },
      {
        type: 'text',
        text: L.metricNote,
        tone: 'muted',
        style: { size: 'caption' },
      },
      {
        type: 'text',
        text: L.storageNote,
        tone: 'muted',
        style: { size: 'caption' },
      },
    ],
  }
}
