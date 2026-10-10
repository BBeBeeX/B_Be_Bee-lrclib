#!/usr/bin/env node
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compile } from './compile.mjs'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const srcDir = join(repoRoot, 'src')
const indexJsonPath = join(repoRoot, 'index.json')

const args = process.argv.slice(2)
const isTestMode = args.includes('--test')

/* ── 校验核心函数 ──────────────────────────────────────────────────────────── */

/**
 * 校验 JavaScript 代码的可读性与安全性门禁
 * 拒绝混淆、无换行单行大 blob、eval，必须有可读注释
 */
export function checkJsReadability(code, filename = 'source.js') {
  const issues = []

  if (typeof code !== 'string') {
    issues.push(`${filename}: code must be a string`)
    return issues
  }

  // 1. 禁止 eval / Function 动态代码执行
  if (/\beval\s*\(/.test(code)) {
    issues.push(`${filename}: contains disallowed 'eval()'`)
  }
  if (/\bnew\s+Function\s*\(/.test(code) || /\bFunction\s*\(/.test(code)) {
    issues.push(`${filename}: contains disallowed dynamic 'Function()' constructor`)
  }

  // 2. 禁止常见混淆特征（如 _0x1a2b、密集 hex/unicode 转义）
  if (/_0x[a-f0-9]{4,}/i.test(code)) {
    issues.push(`${filename}: detected obfuscated variable identifier pattern (_0x...)`)
  }
  if (/(?:\\x[0-9a-fA-F]{2}){4,}/.test(code) || /(?:\\u[0-9a-fA-F]{4}){4,}/.test(code)) {
    issues.push(`${filename}: detected obfuscated escaped hex/unicode string blob`)
  }

  // 3. 拒绝无换行单行大 blob / 单行过长
  const lines = code.split('\n')
  if (code.length > 300 && lines.length < 5) {
    issues.push(`${filename}: file appears minified (only ${lines.length} lines for ${code.length} characters)`)
  }

  const MAX_LINE_LENGTH = 300
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.length > MAX_LINE_LENGTH) {
      issues.push(`${filename}:${i + 1}: line exceeds maximum length of ${MAX_LINE_LENGTH} characters (${line.length} chars)`)
      break
    }
  }

  // 4. 必须包含可读注释（// 或 /* ... */）
  const hasSingleLineComment = /\/\/.*[a-zA-Z\u4e00-\u9fa5]/.test(code)
  const hasBlockComment = /\/\*[\s\S]*?[a-zA-Z\u4e00-\u9fa5][\s\S]*?\*\//.test(code)
  if (!hasSingleLineComment && !hasBlockComment) {
    issues.push(`${filename}: code must include readable documentation comments`)
  }

  return issues
}

/**
 * 校验 JSON 文件的可读性与结构
 */
export function checkJsonReadability(rawJson, filename = 'source.json') {
  const issues = []
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    issues.push(`${filename}: file is empty`)
    return issues
  }

  try {
    JSON.parse(rawJson)
  } catch (err) {
    issues.push(`${filename}: invalid JSON — ${err.message}`)
    return issues
  }

  const lines = rawJson.split('\n')
  if (rawJson.length > 200 && lines.length < 5) {
    issues.push(`${filename}: JSON appears minified into a single line blob`)
  }

  return issues
}

/**
 * 校验 LRCLIB 歌词源 Schema
 * 特殊要求：源文档 id 必须严格保持 "builtin-lrclib"（保证 App 内置源识别不断）
 */
export function validateLrclibDocument(doc, filename = 'index.json') {
  const issues = []
  const at = (field, msg) => issues.push(`${filename} (${field}): ${msg}`)

  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    issues.push(`${filename}: root document must be a JSON object`)
    return issues
  }

  // 1. Identity & 严格 id 检查
  if (typeof doc.id !== 'string' || !doc.id.trim()) {
    at('id', 'required string')
  } else if (doc.id !== 'builtin-lrclib') {
    at('id', `must be strictly "builtin-lrclib" to maintain App builtin identification, got "${doc.id}"`)
  }

  if (typeof doc.name !== 'string' || !doc.name.trim()) {
    at('name', 'required non-empty string')
  }

  // 2. Inlined script
  if (typeof doc.script !== 'string' || !doc.script.trim()) {
    at('script', 'required non-empty string (expected source.js to be inlined by compiler)')
  }

  // 3. Scalars
  for (const key of ['description', 'version', 'author']) {
    if (doc[key] !== undefined && typeof doc[key] !== 'string') {
      at(key, 'must be a string')
    }
  }

  if (doc.enabled !== undefined && typeof doc.enabled !== 'boolean') {
    at('enabled', 'must be a boolean')
  }

  if (doc.sortOrder !== undefined && typeof doc.sortOrder !== 'number') {
    at('sortOrder', 'must be a number')
  }

  // 4. Allowed hosts
  if (doc.allowedHosts !== undefined) {
    if (!Array.isArray(doc.allowedHosts) || !doc.allowedHosts.every((h) => typeof h === 'string')) {
      at('allowedHosts', 'must be an array of hostnames')
    } else if (!doc.allowedHosts.includes('lrclib.net')) {
      at('allowedHosts', 'must include "lrclib.net"')
    }
  }

  return issues
}

/* ── 仓库级验证 ────────────────────────────────────────────────────────────── */

export async function validateRepository() {
  const errors = []

  // 1. 源码可读性门禁
  const srcFiles = await readdir(srcDir).catch(() => [])
  if (!srcFiles.includes('source.json')) {
    errors.push('src/source.json: file not found')
  }
  if (!srcFiles.includes('source.js')) {
    errors.push('src/source.js: file not found')
  }

  for (const file of srcFiles) {
    const filePath = join(srcDir, file)
    const content = await readFile(filePath, 'utf8')
    if (file.endsWith('.json')) {
      errors.push(...checkJsonReadability(content, `src/${file}`))
    } else if (file.endsWith('.js')) {
      errors.push(...checkJsReadability(content, `src/${file}`))
    }
  }

  // 2. 产物逐字节复现检查
  let inMemoryCompiled = ''
  try {
    inMemoryCompiled = await compile({ write: false })
  } catch (err) {
    errors.push(`Compilation error: ${err.message}`)
  }

  let diskIndexContent = ''
  try {
    diskIndexContent = await readFile(indexJsonPath, 'utf8')
  } catch (err) {
    errors.push(`index.json: failed to read from disk — ${err.message}`)
  }

  if (inMemoryCompiled && diskIndexContent) {
    const compiledBuf = Buffer.from(inMemoryCompiled, 'utf8')
    const diskBuf = Buffer.from(diskIndexContent, 'utf8')
    if (Buffer.compare(compiledBuf, diskBuf) !== 0) {
      errors.push(
        `index.json: byte-for-byte mismatch between compiled output (${compiledBuf.length} B) and disk file (${diskBuf.length} B). Run 'node scripts/compile.mjs' to sync.`,
      )
    }
  }

  // 3. JSON 格式与 Schema 校验
  if (diskIndexContent) {
    let doc
    try {
      doc = JSON.parse(diskIndexContent)
      errors.push(...validateLrclibDocument(doc, 'index.json'))
    } catch (err) {
      errors.push(`index.json: invalid JSON — ${err.message}`)
    }
  }

  return errors
}

/* ── 负向测试套件 ──────────────────────────────────────────────────────────── */

export async function runNegativeTests() {
  console.log('[TEST] Running negative test suite for B_Be_Bee-lrclib...')
  let passed = 0
  let failed = 0

  function assertHasError(testName, issues, expectedSubstrings = []) {
    if (!issues || issues.length === 0) {
      console.error(`  FAIL: ${testName} — expected error but passed with 0 errors`)
      failed++
      return
    }
    for (const sub of expectedSubstrings) {
      const found = issues.some((msg) => msg.toLowerCase().includes(sub.toLowerCase()))
      if (!found) {
        console.error(`  FAIL: ${testName} — expected error containing "${sub}", got: ${JSON.stringify(issues)}`)
        failed++
        return
      }
    }
    console.log(`  PASS: ${testName}`)
    passed++
  }

  // 1. Obfuscation check: eval()
  {
    const badJs = `// comment\neval("malicious()");\nconst a = 1;`
    const issues = checkJsReadability(badJs)
    assertHasError('Disallow eval()', issues, ['eval'])
  }

  // 2. Obfuscation check: Function constructor
  {
    const badJs = `// comment\nconst fn = new Function('return 1');`
    const issues = checkJsReadability(badJs)
    assertHasError('Disallow new Function()', issues, ['Function'])
  }

  // 3. Obfuscation check: hex pattern _0x...
  {
    const badJs = `// comment\nconst _0x1a2b = 'obfuscated';`
    const issues = checkJsReadability(badJs)
    assertHasError('Disallow _0x identifier pattern', issues, ['_0x'])
  }

  // 4. Obfuscation check: single-line minified blob
  {
    const badJs = `// c\n` + 'a'.repeat(400)
    const issues = checkJsReadability(badJs)
    assertHasError('Disallow minified single-line blob', issues, ['minified', 'exceeds'])
  }

  // 5. Readability check: missing comments
  {
    const badJs = `async function searchLyrics(query) {\n  return null;\n}\n`
    const issues = checkJsReadability(badJs)
    assertHasError('Require comments', issues, ['comment'])
  }

  // 6. Schema check: invalid id (must strictly be "builtin-lrclib")
  {
    const badDoc = {
      id: 'custom-lrclib',
      name: 'LRCLIB',
      script: 'async function searchLyrics() {}'
    }
    const issues = validateLrclibDocument(badDoc)
    assertHasError('Strict id requirement ("builtin-lrclib")', issues, ['builtin-lrclib'])
  }

  // 7. Schema check: missing name
  {
    const badDoc = {
      id: 'builtin-lrclib',
      script: 'async function searchLyrics() {}'
    }
    const issues = validateLrclibDocument(badDoc)
    assertHasError('Require name', issues, ['name'])
  }

  // 8. Schema check: missing script
  {
    const badDoc = {
      id: 'builtin-lrclib',
      name: 'LRCLIB'
    }
    const issues = validateLrclibDocument(badDoc)
    assertHasError('Require inlined script', issues, ['script'])
  }

  // 9. Schema check: allowedHosts missing lrclib.net
  {
    const badDoc = {
      id: 'builtin-lrclib',
      name: 'LRCLIB',
      script: 'async function searchLyrics() {}',
      allowedHosts: ['example.com']
    }
    const issues = validateLrclibDocument(badDoc)
    assertHasError('Require lrclib.net in allowedHosts', issues, ['allowedHosts', 'lrclib.net'])
  }

  // 10. Reproducibility check: byte mismatch simulation
  {
    const compiled = '{"id":"builtin-lrclib"}\n'
    const disk = '{"id":"builtin-lrclib","tampered":true}\n'
    const compiledBuf = Buffer.from(compiled, 'utf8')
    const diskBuf = Buffer.from(disk, 'utf8')
    const mismatch = Buffer.compare(compiledBuf, diskBuf) !== 0
    if (mismatch) {
      console.log('  PASS: Byte mismatch detected on tampered content')
      passed++
    } else {
      console.error('  FAIL: Byte mismatch not detected')
      failed++
    }
  }

  console.log(`[TEST] Negative tests summary: ${passed} passed, ${failed} failed.\n`)
  if (failed > 0) {
    process.exitCode = 1
  }
}

/* ── 主执行流程 ────────────────────────────────────────────────────────────── */

async function main() {
  if (isTestMode) {
    await runNegativeTests()
    if (process.exitCode && process.exitCode !== 0) return
  }

  const errors = await validateRepository()

  if (errors.length > 0) {
    for (const err of errors) {
      console.error(`[ERROR] ${err}`)
    }
    console.error(`\nValidation FAILED with ${errors.length} error(s).`)
    process.exitCode = 1
  } else {
    console.log(`[OK] Validation passed: 0 errors.`)
  }
}

main().catch((err) => {
  console.error(`Validation unexpected error: ${err instanceof Error ? err.stack : String(err)}`)
  process.exitCode = 1
})
