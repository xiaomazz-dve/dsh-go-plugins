import { HABIT_BY_ID } from './habits.js'

// 规则尽量克制：只在能指出一个具体缺口时才给建议，不靠堆关键词判断好坏。
const FORMAT_RE = /(列表|分点|分条|列点|列出来|列出|罗列|清单|表格|代码块|代码|jsonl?|markdown|\bmd\b|要点|提纲|大纲|步骤|流程|模板|一段话|一句话|摘要|标题|邮件格式|邮件|excel|csv|yaml|xml|html|mermaid|思维导图|脑图|bullet|numbered|outline|table|code block|snippet|format|list|steps|headline|summary|email)/i

const SCOPE_RE = /(受众|读者|观众|用户|客户|学生|家长|同事|老板|领导|团队|面向|给谁|对象|范围|针对|关于|主题|领域|地区|国家|城市|时间范围|期间|版本|型号|预算|人群|行业|公司|产品|项目|课程|学科|章节|职位|岗位|市场|平台|渠道|场景|用途|这段|这篇|这份|这个|那张|那条|以上|以下|上面|下面|audience|reader|for\s+(?:a|an|the|my|our|new|beginner|kids|children|students|customers)|scope|regarding|about|topic|domain|region|country|city|timeframe|period|version|model|price\s*range|budget|industry|company|product|project|course|subject|chapter|market|platform|channel|use\s*case|this\s+(?:text|article|code|file|page|document))/i

const CONSTRAINTS_RE = /(不要|不能|(?<!区)别|必须|务必|一定|不超过|不少于|至少|最多|至多|字数|字以内|以内|左右|大约|只(?!要)|仅|保留|去掉|删除|避免|限制|长度|上限|下限|预算|截止|期限|语气|正式|口语|简短|简洁|详细|完整|中文|英文|日语|保守|激进|客观|主观|must|should not|don't|do not|avoid|no more than|at least|at most|limit|only|without|within|under|over|words|characters|tone|budget|deadline|short|concise|formal|casual|detailed|complete|in\s+(?:chinese|english)|keep|remove|exclude|include)/i

const ROLE_RE = /(你是|请以|作为一名|作为一个|扮演|身份|角色|专家|顾问|老师|教师|律师|医生|工程师|设计师|分析师|产品经理|运营|编辑|教练|导师|助手|教授|研究员|记者|作家|程序员|架构师|面试官|act as|you are|as\s+(?:a|an|the)\s+[a-z]|role|persona|expert|consultant|teacher|lawyer|doctor|engineer|designer|analyst|editor|coach|mentor|assistant|professor|researcher|journalist|writer|developer|architect|interviewer)/i

const EXAMPLES_RE = /(例如|比如|譬如|示例|例子|样例|举例|举个例|举个例子|像这样|像下面|如下|反例|不要像|参考这个|for example|e\.g\.|example|sample|such as|like this|for instance|counterexample|reference)/i

const GOAL_RE = /^(?:请|帮我|帮忙|麻烦|给我|请帮我|我需要|我要|我想|能不能|可以|write|please|help|can you|could you|i need|i want|make|create|draft|generate|summarize|summarise|translate|analyze|analyse|review|fix)/i

const CONDITION_RE = /(?:如果|假如|假设|要是|若(?!干)|只要|除非|前提是|当[^，。；\n]{0,12}(?:时|情况)|在[^，。；\n]{0,12}(?:情况下|时候)|视情况|取决于|\bif\b|\bin case\b|\bunless\b|\bprovided that\b|\bdepending on\b|\bwhen\b)/i

const CONNECTORS_RE = /(另外|此外|同时|并且|而且|还要|还需要|以及|然后|最后还要)/g

const CONFLICTS = [
  /(简短|简洁|简明|精简)[^。；\n]{0,10}(?:但|却|又要|还要|同时)[^。；\n]{0,8}(详细|全面|完整|展开|深入)/i,
  /(详细|全面|完整|展开|深入)[^。；\n]{0,10}(?:但|却|又要|还要|同时)[^。；\n]{0,8}(简短|简洁|简明|精简)/i,
  /(正式|严谨)[^。；\n]{0,10}(?:但|却|又要|还要|同时)[^。；\n]{0,8}(口语|随意|幽默|搞笑)/i,
  /(口语|随意|幽默|搞笑)[^。；\n]{0,10}(?:但|却|又要|还要|同时)[^。；\n]{0,8}(正式|严谨)/i,
  /\b(concise|brief|short)\b[^.;\n]{0,20}\b(but|yet|while)\b[^.;\n]{0,20}\b(detailed|comprehensive|complete)\b/i,
  /\b(detailed|comprehensive|complete)\b[^.;\n]{0,20}\b(but|yet|while)\b[^.;\n]{0,20}\b(concise|brief|short)\b/i,
]

function countMatches(re, text) {
  const matches = text.match(re)
  return matches ? matches.length : 0
}

function hasListShape(text) {
  return /(^|\n)\s*(?:[-*•]|\d+[.、)])\s*/m.test(text)
}

function detectLogic(text) {
  const goal = text.match(GOAL_RE)
  const condition = text.match(CONDITION_RE)
  const kinds = []

  if (condition) {
    const before = text.slice(0, condition.index).trim()
    const afterGoal = goal ? condition.index > goal.index + 3 : condition.index > 10 && /[，,。；;]/.test(before)
    if (afterGoal && before.replace(/\s/gu, '').length >= 6) kinds.push('condition-late')
  }

  const connectors = countMatches(CONNECTORS_RE, text)
  const paragraphs = text.split(/\n+/u).map((line) => line.trim()).filter(Boolean)
  if (connectors >= 3 && !hasListShape(text) && paragraphs.length <= 2) kinds.push('unlayered')

  if (CONFLICTS.some((re) => re.test(text))) kinds.push('conflict')
  return kinds.length > 0 ? kinds : null
}

function formatSentence(text, lang) {
  if (/对比|比较|区别|差异|versus|\bvs\.?\b|\bcompare\b/i.test(text)) {
    return lang === 'zh'
      ? '请用表格对比，列 3 行。'
      : 'Use a table to compare them, 3 rows.'
  }
  if (/代码|程序|函数|脚本|报错|bug|code|function|script|error/i.test(text)) {
    return lang === 'zh'
      ? '请给可运行代码，再加 3 行说明。'
      : 'Give runnable code plus 3 lines of notes.'
  }
  if (/总结|摘要|提炼|概括|summar/i.test(text)) {
    return lang === 'zh'
      ? '请用 3 条要点总结，先给结论。'
      : 'Summarize in 3 bullet points, conclusion first.'
  }
  return lang === 'zh'
    ? '请用 3 条要点列出，先给结论。'
    : 'List 3 bullet points, conclusion first.'
}

function addIssue(id, zhSentence, enSentence) {
  return {
    id,
    reason: HABIT_BY_ID[id].reason,
    suggestion: {
      zh: `加一句就行：\n${zhSentence}`,
      en: `Add one line:\n${enSentence}`,
    },
    insertText: { zh: zhSentence, en: enSentence },
    extensions: HABIT_BY_ID[id].extensions,
  }
}

function addIssueFor(id, text) {
  switch (id) {
    case 'format':
      return addIssue(id, formatSentence(text, 'zh'), formatSentence(text, 'en'))
    case 'scope':
      return addIssue(
        id,
        '对象是___，范围是___，这次只看___。',
        'For ___; scope: ___; focus only on ___.',
      )
    case 'constraints':
      return addIssue(
        id,
        '不超过___字，不要___，必须包含___。',
        'Under ___ words; avoid ___; must include ___.',
      )
    case 'role':
      return addIssue(
        id,
        '请以『___』的身份，向『___』解释。',
        'Answer as a ___ to ___.',
      )
    case 'examples':
      return addIssue(
        id,
        '像『___』这样；不要『___』那样。',
        'Like this: ___; not like this: ___.',
      )
    default:
      return null
  }
}

const LOGIC_COPY = {
  'condition-late': {
    reason: { zh: '条件藏在目标后', en: 'Condition comes after the goal' },
    order: { zh: '条件 → 目标 → 约束 → 格式', en: 'condition → goal → constraints → format' },
    hint: { zh: '把后面的「如果…」挪到最前面。', en: 'Move the late "if…" to the front.' },
  },
  unlayered: {
    reason: { zh: '多要求没分层', en: 'Several asks with no layers' },
    order: { zh: '目标 → 对象 → 约束 → 格式', en: 'goal → object → constraints → format' },
    hint: { zh: '每类要求各写一行，别挤在一起。', en: 'Give each kind of ask its own line.' },
  },
  conflict: {
    reason: { zh: '前后要求轻微矛盾', en: 'A slight conflict between asks' },
    order: { zh: '目标 → 取舍 → 约束 → 格式', en: 'goal → trade-off → constraints → format' },
    hint: { zh: '互相打架的要求，先删掉一个。', en: 'Drop one of the conflicting asks.' },
  },
}

function conflictHint(text) {
  const short = /简短|简洁|简明|精简|concise|brief|short/i.test(text)
  const detail = /详细|全面|完整|展开|深入|detailed|comprehensive|complete/i.test(text)
  if (short && detail) return { zh: '「简短」和「详细」先选一个。', en: 'Pick one: brief or detailed.' }
  const formal = /正式|严谨|formal/i.test(text)
  const casual = /口语|随意|幽默|搞笑|casual|humorous/i.test(text)
  if (formal && casual) return { zh: '「正式」和「口语」先选一个。', en: 'Pick one: formal or casual.' }
  return { zh: '互相打架的要求，先删掉一个。', en: 'Drop one of the conflicting asks.' }
}

function logicIssue(text, kind) {
  const copy = LOGIC_COPY[kind] ?? LOGIC_COPY.unlayered
  const hint = kind === 'conflict' ? conflictHint(text) : copy.hint
  return {
    id: 'logic',
    reason: copy.reason,
    suggestion: {
      zh: `建议顺序：\n${copy.order.zh}\n${hint.zh}`,
      en: `Suggested order:\n${copy.order.en}\n${hint.en}`,
    },
    insertText: {
      zh: `建议顺序：${copy.order.zh}`,
      en: `Suggested order: ${copy.order.en}`,
    },
    extensions: HABIT_BY_ID.logic.extensions,
  }
}

export function analyzeDraft(text) {
  const clean = typeof text === 'string' ? text.trim() : ''
  const missing = []
  if (clean !== '') {
    if (!FORMAT_RE.test(clean)) missing.push('format')
    if (!SCOPE_RE.test(clean)) missing.push('scope')
    if (!CONSTRAINTS_RE.test(clean)) missing.push('constraints')
    if (!ROLE_RE.test(clean)) missing.push('role')
    if (!EXAMPLES_RE.test(clean)) missing.push('examples')
  }

  const logicKinds = detectLogic(clean)
  const issues = []
  if (logicKinds) issues.push(logicIssue(clean, logicKinds[0]))
  for (const id of missing) {
    const issue = addIssueFor(id, clean)
    if (issue) issues.push(issue)
  }

  return {
    issues,
    missing: new Set(missing),
    logic: logicKinds ? logicKinds[0] : null,
  }
}

export function habitSatisfied(analysis, habitId) {
  if (habitId === 'logic') return analysis.logic === null
  return !analysis.missing.has(habitId)
}
