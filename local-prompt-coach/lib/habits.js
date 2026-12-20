// 六个习惯的定义。每次只从这里面选一个，不一次给多项建议。
export const COOLDOWN_MS = 24 * 60 * 60 * 1000

export const HABITS = [
  {
    id: 'format',
    name: { zh: '输出格式', en: 'Output format' },
    reason: {
      zh: '缺输出形状（列表/表格/代码/一句话）',
      en: 'No output shape (list, table, code or one line)',
    },
    extensions: {
      zh: [
        '具体化：要列表、表格、代码块，还是只用一句话。',
        '反例：只说「帮我看看」，不知道要什么输出。',
        '下一步：先定形状，再补内容。',
      ],
      en: [
        'Concretely: a list, a table, a code block, or just one line?',
        'Counterexample: "take a look" — no clue what shape to return.',
        'Next: choose the shape before the content.',
      ],
    },
  },
  {
    id: 'scope',
    name: { zh: '对象范围', en: 'Object and scope' },
    reason: {
      zh: '缺对象、受众或范围',
      en: 'No object, audience or scope',
    },
    extensions: {
      zh: [
        '具体化：查什么、给谁看、范围到哪。',
        '反例：「帮我总结一下」——总结哪份、给谁？',
        '下一步：先圈范围，再提要求。',
      ],
      en: [
        'Concretely: what to look at, for whom, and how far.',
        'Counterexample: "summarize it" — which text, for whom?',
        'Next: set the boundary before the request.',
      ],
    },
  },
  {
    id: 'constraints',
    name: { zh: '约束条件', en: 'Constraints' },
    reason: {
      zh: '缺长度、禁止项或必须项',
      en: 'No length, exclusions or must-haves',
    },
    extensions: {
      zh: [
        '具体化：长度、必须包含、不要什么。',
        '反例：「专业一点」——多专业才算够？',
        '下一步：先加一条硬约束。',
      ],
      en: [
        'Concretely: length, must-include, and what to avoid.',
        'Counterexample: "make it professional" — how professional?',
        'Next: add one hard limit first.',
      ],
    },
  },
  {
    id: 'role',
    name: { zh: '角色/受众', en: 'Role and audience' },
    reason: {
      zh: '缺 AI 的身份或受众',
      en: 'No role for the AI or audience',
    },
    extensions: {
      zh: [
        '具体化：让 AI 用哪种身份、对谁说话。',
        '反例：「解释一下」——老师讲和专家讲不一样。',
        '下一步：先定身份，再定受众。',
      ],
      en: [
        'Concretely: which role should the AI speak in, to whom?',
        'Counterexample: "explain it" — a teacher and an expert differ.',
        'Next: set the role, then the audience.',
      ],
    },
  },
  {
    id: 'examples',
    name: { zh: '示例/反例', en: 'Examples' },
    reason: {
      zh: '缺样例或反例',
      en: 'No sample or counterexample',
    },
    extensions: {
      zh: [
        '具体化：给一个「像这样」和「不要这样」。',
        '反例：「风格好一点」——好是什么样？',
        '下一步：先放一个短例子。',
      ],
      en: [
        'Concretely: one "like this" and one "not like this".',
        'Counterexample: "better style" — what does better mean?',
        'Next: add one short example first.',
      ],
    },
  },
  {
    id: 'logic',
    name: { zh: '逻辑顺序', en: 'Logical order' },
    reason: {
      zh: '条件靠后、要求没分层或轻微矛盾',
      en: 'Late condition, unlayered asks or a slight conflict',
    },
    extensions: {
      zh: [
        '具体化：条件、目标、约束分开写。',
        '反例：目标说完才补「如果…」，容易漏条件。',
        '下一步：先写条件，再写目标。',
      ],
      en: [
        'Concretely: write condition, goal and constraints separately.',
        'Counterexample: a late "if…" after the goal is easy to miss.',
        'Next: condition first, goal second.',
      ],
    },
  },
]

export const HABIT_IDS = HABITS.map((habit) => habit.id)
export const HABIT_BY_ID = Object.fromEntries(HABITS.map((habit) => [habit.id, habit]))

// 先处理最影响执行的一项。逻辑顺序只在实际检测到顺序问题时插到最前。
export const PRIORITY = ['format', 'scope', 'constraints', 'role', 'examples', 'logic']
