// 用假宿主验证每日大脑插件的清单处理函数与视图数据
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dailymind-'))
process.env.DAILY_MIND_DIR = tmp
// 测试不启动真实后台服务
process.env.DAILY_MIND_SCRIPT = '/bin/true'
process.env.DAILY_MIND_ENSURE = '/bin/true'
fs.mkdirSync(path.join(tmp, 'daily'), { recursive: true })
const day = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date())
fs.writeFileSync(path.join(tmp, 'daily', `${day}.json`), JSON.stringify({
  date: day, generatedAt: new Date().toISOString(), itemCount: 1,
  summary: '测试总结', highlights: ['亮点'], todos: ['待办'],
  sections: [{ key: 'ideas', title: '灵感想法', items: [{ title: '一个点子', summary: '要点', action: '下一步' }] }]
}))
const mod = await import(new URL('../lib/index.js', import.meta.url))
const handlers = {}
const panels = {}
let stripFn = null
const ctx = {
  inject: (_deps, cb) => cb(ctx),
  dshGo: {
    on: (id, fn) => { handlers[id] = fn },
    strip: (id, fn) => { stripFn = fn },
    panel: (id, def) => { panels[id] = def },
  },
}
mod.apply(ctx)
const assert = (cond, msg) => { if (!cond) throw new Error(msg) }
// 手动保存 + 去重
const r1 = handlers['mind-save-draft']({ draft: '今天的想法' })
assert(r1.toast.includes('已存入'), 'draft save failed: ' + JSON.stringify(r1))
const r2 = handlers['mind-save-draft']({ draft: '今天的想法' })
assert(r2.toast.includes('已经'), 'dedupe failed: ' + JSON.stringify(r2))
const r3 = handlers['mind-save-draft']({ draft: '' })
assert(r3.toast.includes('没有'), 'empty guard failed')
const inbox = fs.readFileSync(path.join(tmp, 'inbox.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
assert(inbox.length === 1, 'inbox count wrong')
assert(inbox[0].source === 'manual' && inbox[0].kind === 'thought', 'item fields wrong')
// 面板数据和视图
let emitted
const fakeScope = {}
const caps = { locale: 'zh-CN' }
for (const id of ['mind-daily', 'mind-inbox', 'mind-sources', 'mind-source-edit']) {
  const view = panels[id].view(fakeScope, caps)
  assert(view && view.type === 'stack', id + ' view invalid')
  panels[id].data(fakeScope, (d) => { emitted = d }, {})
  assert(emitted, id + ' data missing')
}
const sourcesView = panels['mind-sources'].view(fakeScope, caps)
const addAction = sourcesView.children
  .find((child) => child.type === 'actions')?.items
  .find((item) => item.action === 'add_software')
assert(addAction && addAction.label.includes('添加软件'), 'missing prominent add-software action')
const request = panels['mind-source-edit'].actions.request_software(fakeScope, {})
assert(
  request && typeof request.insert === 'string' && request.insert.includes('软件名'),
  'new-software request should insert the template into the chat composer',
)
// 阶段 1：待办/回顾可点开并完成/撤销
let dailyDataOut
panels['mind-daily'].data(fakeScope, (d) => { dailyDataOut = d }, {})
assert(Array.isArray(dailyDataOut.todoRows) && dailyDataOut.todoRows[0].action?.id === 'open_detail', 'todoRows missing detail action')
const todoKey = dailyDataOut.todoRows[0].action.args.key
assert(dailyDataOut.reviewRows.some((row) => row.action?.args?.key === todoKey), 'todo should appear in review queue')
panels['mind-daily'].actions.open_detail(fakeScope, { value: { args: { key: todoKey } } })
const detailView = panels['mind-daily'].view(fakeScope, caps)
assert(detailView.title === '条目详情', 'detail view not opened: ' + detailView.title)
const doneEffects = panels['mind-daily'].actions.mark_done(fakeScope)
assert(Array.isArray(doneEffects), 'mark_done should return effects')
const actionsFile = JSON.parse(fs.readFileSync(path.join(tmp, 'actions.json'), 'utf8'))
assert(actionsFile.items[todoKey].status === 'done', 'done state not saved')
panels['mind-daily'].data(fakeScope, (d) => { dailyDataOut = d }, {})
assert(!dailyDataOut.reviewRows.some((row) => row.action?.args?.key === todoKey), 'done item still in review queue')
panels['mind-daily'].actions.undo_action(fakeScope)
panels['mind-daily'].data(fakeScope, (d) => { dailyDataOut = d }, {})
assert(dailyDataOut.reviewRows.some((row) => row.action?.args?.key === todoKey), 'undo did not restore review item')
panels['mind-daily'].actions.close_detail(fakeScope)
const mainView = panels['mind-daily'].view(fakeScope, caps)
assert(mainView.children.some((child) => child.type === 'form' && child.submit === 'ask'), 'ask form missing')
assert(
  mainView.children.some((child) => child.type === 'actions' && child.items.some((item) => item.action === 'weekly')),
  'weekly button missing',
)
// 阶段 2：收件箱搜索、原文详情与来源跳转
panels['mind-inbox'].data(fakeScope, (d) => { emitted = d }, {})
assert(emitted.rows[0].action?.id === 'open_item', 'inbox row should open detail')
const inboxId = emitted.rows[0].action.args.id
panels['mind-inbox'].actions.open_item(fakeScope, { value: { args: { id: inboxId } } })
const inboxDetail = panels['mind-inbox'].view(fakeScope, caps)
assert(inboxDetail.title === '原文', 'inbox detail title wrong: ' + inboxDetail.title)
assert(JSON.stringify(inboxDetail).includes('今天的想法'), 'inbox detail missing text')
panels['mind-inbox'].actions.back_inbox(fakeScope)
panels['mind-inbox'].actions.search(fakeScope, { value: { query: '今天的' } })
panels['mind-inbox'].data(fakeScope, (d) => { emitted = d }, {})
assert(emitted.rows.length === 1 && emitted.total.includes('1 / 1'), 'search result wrong: ' + JSON.stringify(emitted.total))
panels['mind-inbox'].actions.search(fakeScope, { value: { query: '不存在的词' } })
panels['mind-inbox'].data(fakeScope, (d) => { emitted = d }, {})
assert(emitted.rows.length === 0, 'search should return no rows for missing term')
panels['mind-inbox'].actions.clear_search(fakeScope)
const openSource = panels['mind-daily'].actions.open_source_item(fakeScope, { value: { args: { id: inboxId } } })
assert(openSource && openSource.open === 'panel:mind-inbox', 'source open effect wrong: ' + JSON.stringify(openSource))
const inboxViewAfter = panels['mind-inbox'].view(fakeScope, caps)
assert(inboxViewAfter.title === '原文', 'open_source_item should show inbox detail')
panels['mind-inbox'].actions.back_inbox(fakeScope)
const askEmpty = panels['mind-daily'].actions.ask(fakeScope, { value: {} })
assert(askEmpty && askEmpty.toast && askEmpty.toast.includes('先写'), 'empty ask guard missing')
// strip 输出
let stripOut
const cleanup = stripFn(fakeScope, (d) => { stripOut = d }, caps)
assert(stripOut && stripOut.text.includes('今日大脑：'), 'strip text wrong: ' + JSON.stringify(stripOut))
console.log('plugin mock test ok:', stripOut.text)
cleanup?.()
fs.rmSync(tmp, { recursive: true, force: true })
process.exit(0)
