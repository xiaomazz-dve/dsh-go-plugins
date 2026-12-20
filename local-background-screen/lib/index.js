// 虚拟屏优先：手机操控需要屏幕时，默认在 DSH Go 不打扰模式的后台虚拟屏完成，失败再回退主屏。
export const name = 'local-background-screen'

const PROMPT = `手机操控补充（虚拟屏优先）：
- 凡是要用屏幕才能完成的手机任务（读屏、打开应用、点按、输入、滚动），默认在 DSH Go 后台虚拟屏进行，不要切换或操作主屏。
- open 用 background:true；screen 用 background:true；连续操作交给 run，并设 screen:"background"；之后用返回的 b 开头屏号继续操作。
- 后台屏返回不可用或报错时，立即改用主屏完成任务，并说明已回退；同一后台屏调用不要反复重试。
- 密码、验证码、支付、系统设置等仍按手机操控规则交还用户确认。`

const INSERT = `请用虚拟屏（后台屏）完成下面的手机任务，主屏不要动；虚拟屏不可用时再回退主屏，并告诉我。\n`

export function apply(ctx) {
  // 只有主机确实注册了手机屏幕工具时才注入提示，其他会话和智能体不受影响。
  ctx.inject(['systemPrompt', 'tools'], (ctx) => {
    ctx.systemPrompt.context({
      name: 'dsh-go:background-screen-first',
      order: 1256,
      required: true,
      interpolate: false,
      text: ({ agent }) => {
        try {
          return ctx.tools.registered('mcp__phone__screen', agent) !== undefined ? PROMPT : ''
        } catch {
          return ''
        }
      },
    })
  })

  ctx.inject(['dshGo'], (ctx) => {
    ctx.dshGo.on('bg-task', () => ({ insert: INSERT }))

    ctx.dshGo.panel('about', {
      view: (scope, caps) => {
        const en = String(caps.locale).startsWith('en')
        return {
          type: 'stack',
          title: en ? 'Virtual screen' : '虚拟屏',
          children: [
            {
              type: 'callout',
              tone: 'info',
              text: en
                ? 'Phone tasks that need the screen automatically run on the background virtual display; the main screen stays put.'
                : '需要屏幕的手机任务会自动优先在后台虚拟屏执行，主屏保持不动。',
            },
            {
              type: 'keyValue',
              items: en
                ? [
                    ['Read screen', 'screen background'],
                    ['Open app', 'open background'],
                    ['Multi-step', 'run screen=background'],
                    ['Unavailable', 'fall back to main'],
                  ]
                : [
                    ['读屏', 'screen background'],
                    ['打开应用', 'open background'],
                    ['连续操作', 'run screen=background'],
                    ['不可用时', '回退主屏'],
                  ],
            },
            {
              type: 'text',
              tone: 'muted',
              text: en
                ? 'Depends on Phone control → Do not disturb mode. If it is off, tasks fall back to the main screen.'
                : '依赖「设置 › 手机操控 › 不打扰模式」；关闭后会自动回退到主屏。',
            },
            {
              type: 'text',
              tone: 'muted',
              text: en
                ? 'Passwords, verification codes, payments and system settings still require you.'
                : '密码、验证码、支付和系统设置仍按手机操控规则交还你确认。',
            },
          ],
        }
      },
    })
  })
}
