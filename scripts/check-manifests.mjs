#!/usr/bin/env node
// 检查每个插件的基础清单声明：版本、engines.dsh、dshGo.minApp 和入口文件。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dirs = fs
  .readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name.startsWith('local-'))
  .map((entry) => entry.name)
  .sort()

const problems = []
if (dirs.length === 0) problems.push('没有找到 local-* 插件目录')

for (const name of dirs) {
  const dir = path.join(root, name)
  let pkg
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  } catch (error) {
    problems.push(`${name}: 无法读取 package.json (${error.message})`)
    continue
  }
  if (pkg.name !== name) problems.push(`${name}: package.json 的 name 应为 ${name}`)
  if (!pkg.version) problems.push(`${name}: 缺少 version`)
  if (typeof pkg.engines?.dsh !== 'string' || !pkg.engines.dsh.trim()) {
    problems.push(`${name}: 缺少 engines.dsh`)
  }
  if (pkg.dshGo?.v !== 1) problems.push(`${name}: dshGo.v 应为 1`)
  if (
    typeof pkg.dshGo?.minApp !== 'string'
    || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.dshGo.minApp)
  ) {
    problems.push(`${name}: 缺少或无效的 dshGo.minApp`)
  }
  const patch = pkg.dsh?.bundle?.patch
  if (!patch) problems.push(`${name}: 缺少 dsh.bundle.patch`)
  else if (!fs.existsSync(path.join(dir, patch))) problems.push(`${name}: patch 文件不存在: ${patch}`)
  if (!pkg.main) problems.push(`${name}: 缺少 main`)
  else if (!fs.existsSync(path.join(dir, pkg.main))) problems.push(`${name}: main 文件不存在: ${pkg.main}`)
}

if (problems.length > 0) {
  console.error('Manifest check failed:')
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

console.log(`Manifest check passed (${dirs.length} plugins)`)
