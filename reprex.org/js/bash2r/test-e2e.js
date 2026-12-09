#!/usr/bin/env node
// test-e2e.js — End-to-end bash2r tests
// Translates bash → R, executes R in webR (WASM sandbox), compares output
// against hardcoded expected bash outputs.
//
// Run: node reprex.org/js/bash2r/test-e2e.js (from project root, or from pocs/)

// ── Windows webR fix ─────────────────────────────────────
// webR has a bug on Windows where it passes bare Windows paths to
// Node.js Worker threads and dynamic import(), which require file:// URLs.
// We patch Worker and the webr-worker.js to handle this.
const { Worker: OrigWorker } = require('worker_threads');
const { pathToFileURL } = require('url');
const nodepath = require('path');

function PatchedWorker(filename, options) {
  if (typeof filename === 'string') {
    if (filename.startsWith('file:///')) filename = new URL(filename);
    else if (nodepath.isAbsolute(filename)) filename = new URL(pathToFileURL(filename));
  }
  return new OrigWorker(filename, options);
}
PatchedWorker.prototype = OrigWorker.prototype;
Object.defineProperty(globalThis, 'Worker', {
  get() { return PatchedWorker },
  set() {},
  configurable: true,
});

// ── Load translation pipeline (reuse from test.js) ──────
// We re-use the same CommonJS translation code from test.js
// by requiring the test.js internals. For now, inline the translator.
const sh = require('../../lib/js/mvdan-sh.js');
const syntax = sh.syntax;
const parser = syntax.NewParser();

function getNodeType(node) { return syntax.NodeType(node) }
function parse(code) { return parser.Parse(code, 'input.sh') }

function escapeR(str) {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')
}
function wordToString(word) {
  if (!word || !word.Parts) return ''
  return word.Parts.map(partToString).join('')
}
function partToString(part) {
  const type = getNodeType(part)
  switch (type) {
    case 'Lit': return part.Value
    case 'SglQuoted': return part.Value
    case 'DblQuoted': return part.Parts ? part.Parts.map(partToString).join('') : ''
    case 'ParamExp': return `\${${part.Param.Value}}`
    case 'CmdSubst': return `$(...)`
    default: return ''
  }
}
function wordToR(word) {
  if (!word || !word.Parts) return '""'
  if (word.Parts.length === 1) return partToR(word.Parts[0])
  const segments = word.Parts.map(part => {
    const type = getNodeType(part)
    if (type === 'Lit') return `"${escapeR(part.Value)}"`
    if (type === 'SglQuoted') return `"${escapeR(part.Value)}"`
    if (type === 'ParamExp') return paramExpToR(part)
    if (type === 'DblQuoted') return dblQuotedToR(part)
    return partToR(part)
  })
  return `paste0(${segments.join(', ')})`
}
function partToR(part) {
  const type = getNodeType(part)
  switch (type) {
    case 'Lit': return `"${escapeR(part.Value)}"`
    case 'SglQuoted': return `"${escapeR(part.Value)}"`
    case 'DblQuoted': return dblQuotedToR(part)
    case 'ParamExp': return paramExpToR(part)
    case 'CmdSubst': return stmtsToR(part.Stmts)
    default: return `"${type}"`
  }
}
function dblQuotedToR(part) {
  if (!part.Parts) return '""'
  const hasExpansion = part.Parts.some(p => getNodeType(p) !== 'Lit')
  if (!hasExpansion) return `"${part.Parts.map(p => escapeR(p.Value)).join('')}"`
  const segments = part.Parts.map(p => {
    const pt = getNodeType(p)
    if (pt === 'Lit') return `"${escapeR(p.Value)}"`
    if (pt === 'ParamExp') return paramExpToR(p)
    if (pt === 'CmdSubst') return stmtsToR(p.Stmts)
    return partToR(p)
  })
  return `paste0(${segments.join(', ')})`
}
function paramExpToR(part) {
  const varName = part.Param.Value
  if (!part.Exp && !part.Slice && !part.Repl && !part.Length) return varName
  if (part.Length) return `nchar(${varName})`
  if (part.Repl) {
    const orig = part.Repl.Orig ? wordToString(part.Repl.Orig) : ''
    const with_ = part.Repl.With ? wordToString(part.Repl.With) : ''
    const fn = part.Repl.All ? 'gsub' : 'sub'
    return `${fn}("${escapeR(orig)}", "${escapeR(with_)}", ${varName})`
  }
  return varName
}

// ── Pipes ────────────────────────────────────────────────
const PIPE_SENTINEL = '__PIPE_IN__'
function extractDataExpr(rCode) {
  const m = rCode.match(/^cat\((.*),\s*sep="\\n"\)$/)
  if (m) return m[1]
  // cat(expr, "\n") — strip the newline arg
  const m2 = rCode.match(/^cat\((.*),\s*"\\n"\)$/)
  if (m2) return m2[1]
  // cat(expr, "\n", sep="") — echo pattern
  const m3 = rCode.match(/^cat\((.*),\s*"\\n",\s*sep=""\)$/)
  if (m3) return m3[1]
  // cat(paste(...), "\n", sep="") — multi-arg echo pattern
  const m4 = rCode.match(/^cat\((paste\(.*\)),\s*"\\n",\s*sep=""\)$/)
  if (m4) return m4[1]
  return rCode
}
function chainPipe(leftR, rightR) {
  const leftData = extractDataExpr(leftR)
  if (rightR.includes(PIPE_SENTINEL)) {
    return rightR.replace(new RegExp(PIPE_SENTINEL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), `(${leftData})`)
  }
  return `${leftData} |>\n  (\\(.) ${rightR})()`
}

// ── Flag parser ──────────────────────────────────────────
function parseFlags(args, spec) {
  const strs = args.map(wordToString)
  const flags = {}, positional = [], rawPositional = []
  for (const [name, s] of Object.entries(spec)) {
    if (s.type === 'boolean') flags[name] = false
    else if ('default' in s) flags[name] = s.default
    else flags[name] = null
  }
  const lookup = {}
  for (const [name, s] of Object.entries(spec)) {
    lookup[`-${name}`] = name
    if (name.length > 1) lookup[`--${name}`] = name
    if (s.aliases) for (const a of s.aliases) lookup[a] = name
  }
  for (let i = 0; i < strs.length; i++) {
    const arg = strs[i]
    if (arg === '--') { for (let j = i+1; j < strs.length; j++) { positional.push(strs[j]); rawPositional.push(args[j]) } break }
    if (arg.startsWith('--') && arg.includes('=')) {
      const eqIdx = arg.indexOf('='), flagStr = arg.slice(0, eqIdx), value = arg.slice(eqIdx+1)
      const name = lookup[flagStr]; if (name) { flags[name] = value; continue }
    }
    if (arg.startsWith('--')) {
      const name = lookup[arg]; if (name) { const s = spec[name]; if (s.type === 'boolean') flags[name] = true; else if (i+1 < strs.length) flags[name] = strs[++i]; continue }
    }
    if (arg.startsWith('-') && arg.length > 1 && !arg.startsWith('--')) {
      const wholeMatch = lookup[arg]
      if (wholeMatch) { const s = spec[wholeMatch]; if (s.type === 'boolean') flags[wholeMatch] = true; else if (i+1 < strs.length) flags[wholeMatch] = strs[++i]; continue }
      let consumed = false
      for (let c = 1; c < arg.length; c++) {
        const charFlag = `-${arg[c]}`, name = lookup[charFlag]
        if (name) { const s = spec[name]; if (s.type === 'boolean') { flags[name] = true; consumed = true } else { const rest = arg.slice(c+1); if (rest) flags[name] = rest; else if (i+1 < strs.length) flags[name] = strs[++i]; consumed = true; break } } else { consumed = false; break }
      }
      if (consumed) continue
    }
    positional.push(arg); rawPositional.push(args[i])
  }
  return { flags, positional, raw: rawPositional }
}

// ── Command translators (subset needed for e2e tests) ────
const COMMANDS = {}

COMMANDS.echo = (args) => {
  if (args.length === 0) return 'cat("\\n")'
  const strs = args.map(wordToString)
  let startIdx = 0, noNewline = false
  if (strs[0] === '-n') { noNewline = true; startIdx = 1 }
  if (strs[0] === '-e') { startIdx = 1 }
  const rArgs = args.slice(startIdx).map(wordToR)
  if (noNewline) return `cat(${rArgs.join(', ')}, sep=" ")`
  if (rArgs.length === 1) return `cat(${rArgs[0]}, "\\n", sep="")`
  return `cat(paste(${rArgs.join(', ')}), "\\n", sep="")`
}
COMMANDS.cat = (args) => {
  if (args.length === 0) return `cat(${PIPE_SENTINEL}, sep="\\n")`
  const { positional, raw } = parseFlags(args, { n: { type: 'boolean' } })
  if (positional.length === 0) return `cat(${PIPE_SENTINEL}, sep="\\n")`
  if (positional.length === 1) return `cat(readLines(${wordToR(raw[0])}), sep="\\n")`
  const reads = raw.map(f => `readLines(${wordToR(f)})`).join(', ')
  return `cat(c(${reads}), sep="\\n")`
}
COMMANDS.grep = (args) => {
  const { flags, positional, raw } = parseFlags(args, {
    i: { type: 'boolean' }, v: { type: 'boolean' }, c: { type: 'boolean' },
    l: { type: 'boolean' }, n: { type: 'boolean' }, q: { type: 'boolean' },
    E: { type: 'boolean' }, o: { type: 'boolean' }, e: { type: 'value' },
    r: { type: 'boolean' }, R: { type: 'boolean' },
  })
  const pattern = flags.e || positional[0] || ''
  const fileRaw = flags.e ? raw : raw.slice(1)
  const fileArgs = flags.e ? positional : positional.slice(1)
  const file = fileArgs[0]
  const ic = flags.i ? ', ignore.case=TRUE' : ''
  const inv = flags.v ? ', invert=TRUE' : ''
  const input = file ? `readLines(${wordToR(fileRaw[0])})` : PIPE_SENTINEL
  if (flags.c) return `cat(length(grep("${escapeR(pattern)}", ${input}${ic}${inv})), "\\n", sep="")`
  return `cat(grep("${escapeR(pattern)}", ${input}, value=TRUE${ic}${inv}), sep="\\n")`
}
COMMANDS.sed = (args) => {
  const strs = args.map(wordToString)
  let expr = null; const files = []
  for (let i = 0; i < strs.length; i++) {
    if (strs[i] === '-e') expr = strs[++i]
    else if (strs[i].match(/^s[\/|#]/)) expr = strs[i]
    else if (!strs[i].startsWith('-')) files.push(strs[i])
  }
  if (!expr) return `cat("sed: no expression\\n", file=stderr())`
  const sep = expr[1], parts = expr.split(sep)
  const pattern = escapeR(parts[1] || ''), replacement = escapeR(parts[2] || '')
  const fn = parts[3]?.includes('g') ? 'gsub' : 'sub'
  const input = files.length > 0 ? `readLines("${escapeR(files[0])}")` : PIPE_SENTINEL
  return `cat(${fn}("${pattern}", "${replacement}", ${input}), sep="\\n")`
}
COMMANDS.sort = (args) => {
  const { flags, positional, raw } = parseFlags(args, { r: { type: 'boolean' }, n: { type: 'boolean' }, u: { type: 'boolean' } })
  const input = positional.length > 0 ? `readLines(${wordToR(raw[0])})` : PIPE_SENTINEL
  let expr = flags.n ? `sort(as.numeric(${input}), na.last=TRUE${flags.r ? ', decreasing=TRUE' : ''})` : `sort(${input}${flags.r ? ', decreasing=TRUE' : ''})`
  if (flags.u) expr = `unique(${expr})`
  return `cat(${expr}, sep="\\n")`
}
COMMANDS.uniq = (args) => {
  const { flags } = parseFlags(args, { c: { type: 'boolean' }, d: { type: 'boolean' } })
  const input = PIPE_SENTINEL
  if (flags.c) return `{ .x <- rle(${input}); cat(paste0(formatC(.x$lengths, width=7), " ", .x$values), sep="\\n") }`
  if (flags.d) return `cat(rle(${input})$values[rle(${input})$lengths > 1], sep="\\n")`
  return `cat(rle(${input})$values, sep="\\n")`
}
COMMANDS.wc = (args) => {
  const { flags, positional, raw } = parseFlags(args, { l: { type: 'boolean' }, w: { type: 'boolean' }, c: { type: 'boolean' } })
  const fileR = positional.length > 0 ? wordToR(raw[0]) : null
  const input = fileR ? `readLines(${fileR})` : PIPE_SENTINEL
  if (flags.l) {
    const count = `length(${input})`
    return fileR ? `cat(paste(${count}, ${fileR}), "\\n", sep="")` : `cat(${count}, "\\n", sep="")`
  }
  const count = `length(${input})`
  return fileR ? `cat(paste(${count}, ${fileR}), "\\n", sep="")` : `cat(${count}, "\\n", sep="")`
}
COMMANDS.head = (args) => {
  const { flags, positional, raw } = parseFlags(args, { n: { type: 'value', default: '10' } })
  const n = parseInt(flags.n) || 10
  if (positional.length > 0) return `cat(readLines(${wordToR(raw[0])}, n=${n}), sep="\\n")`
  return `cat(head(${PIPE_SENTINEL}, ${n}), sep="\\n")`
}
COMMANDS.tail = (args) => {
  const { flags, positional, raw } = parseFlags(args, { n: { type: 'value', default: '10' } })
  const n = parseInt(flags.n) || 10
  const input = positional.length > 0 ? `readLines(${wordToR(raw[0])})` : PIPE_SENTINEL
  return `cat(tail(${input}, ${n}), sep="\\n")`
}
COMMANDS.cut = (args) => {
  const { flags } = parseFlags(args, { d: { type: 'value', default: '\t' }, f: { type: 'value' }, c: { type: 'value' } })
  if (flags.f) {
    const fieldIdx = parseInt(flags.f)
    return `cat(sapply(strsplit(${PIPE_SENTINEL}, "${escapeR(flags.d)}"), function(x) x[${fieldIdx}]), sep="\\n")`
  }
  return `cat(${PIPE_SENTINEL}, sep="\\n")`
}
COMMANDS.tr = (args) => {
  const strs = args.map(wordToString)
  let delete_ = false; const sets = []
  for (const s of strs) { if (s === '-d') delete_ = true; else sets.push(s) }
  const set1 = sets[0] || '', set2 = sets[1] || ''
  if (set1 === 'a-z' && set2 === 'A-Z') return `cat(toupper(${PIPE_SENTINEL}), sep="\\n")`
  if (set1 === 'A-Z' && set2 === 'a-z') return `cat(tolower(${PIPE_SENTINEL}), sep="\\n")`
  if (delete_) return `cat(gsub("[${escapeR(set1)}]", "", ${PIPE_SENTINEL}), sep="\\n")`
  return `cat(chartr("${escapeR(set1)}", "${escapeR(set2)}", ${PIPE_SENTINEL}), sep="\\n")`
}
COMMANDS.printf = (args) => {
  const strs = args.map(wordToString)
  if (strs.length === 0) return ''
  const fmt = strs[0]
  const fmtArgs = strs.slice(1).map(a => /^\d+(\.\d+)?$/.test(a) ? a : `"${escapeR(a)}"`)
  if (fmtArgs.length > 0) return `cat(sprintf("${escapeR(fmt)}", ${fmtArgs.join(', ')}))`
  return `cat("${escapeR(fmt)}")`
}
COMMANDS.basename = (args) => {
  const strs = args.map(wordToString)
  return `cat(basename("${escapeR(strs[0] || '')}"), "\\n", sep="")`
}
COMMANDS.dirname = (args) => {
  const strs = args.map(wordToString)
  return `cat(dirname("${escapeR(strs[0] || '')}"), "\\n", sep="")`
}
COMMANDS.pwd = () => 'cat(getwd(), "\\n", sep="")'
COMMANDS.seq = (args) => {
  const strs = args.map(wordToString)
  if (strs.length === 1) return `cat(seq_len(${strs[0]}), sep="\\n")`
  if (strs.length === 2) return `cat(seq(${strs[0]}, ${strs[1]}), sep="\\n")`
  return `cat(seq(${strs[0]}, ${strs[2]}, by=${strs[1]}), sep="\\n")`
}
COMMANDS.true = () => 'invisible(TRUE)'
COMMANDS.false = () => 'invisible(FALSE)'
COMMANDS.date = () => 'cat(format(Sys.time(), "%a %b %d %H:%M:%S %Z %Y"), "\\n", sep="")'
COMMANDS.cd = (args) => {
  if (args.length === 0) return 'setwd(Sys.getenv("HOME"))'
  return `setwd("${escapeR(wordToString(args[0]))}")`
}
COMMANDS.export = (args) => {
  const strs = args.map(wordToString)
  return strs.filter(s => s.includes('=')).map(s => { const [k,...v] = s.split('='); return `Sys.setenv(${k}="${escapeR(v.join('='))}")` }).join('; ') || ''
}

COMMANDS.awk = (args) => {
  const strs = args.map(wordToString)
  let program = null, fieldSep = null
  const files = []
  for (let i = 0; i < strs.length; i++) {
    if (strs[i] === '-F') fieldSep = strs[++i]
    else if (strs[i].startsWith('-F')) fieldSep = strs[i].slice(2)
    else if (!strs[i].startsWith('-') && program === null) program = strs[i]
    else if (!strs[i].startsWith('-')) files.push(strs[i])
  }
  if (!program) return `cat("awk: no program\\n", file=stderr())`
  const sep = fieldSep ? `"${escapeR(fieldSep)}"` : '"\\\\s+"'
  const input = files.length > 0 ? `readLines("${escapeR(files[0])}")` : PIPE_SENTINEL
  const printMatch = program.match(/^\{?\s*print\s+\$(\d+)\s*\}?$/)
  if (printMatch) {
    const field = parseInt(printMatch[1])
    return `cat(sapply(strsplit(${input}, ${sep}), function(x) x[${field}]), sep="\\n")`
  }
  if (/^\{?\s*print(\s+\$0)?\s*\}?$/.test(program)) return `cat(${input}, sep="\\n")`
  return `cat("bash: awk: complex awk not supported\\n", file=stderr())`
}
COMMANDS.touch = (args) => {
  const strs = args.map(wordToString)
  if (strs.length === 0) return `cat("touch: missing operand\\n", file=stderr())`
  const files = strs.map(f => `"${escapeR(f)}"`).join(', ')
  return `invisible(sapply(c(${files}), function(f) if (!file.exists(f)) file.create(f) else Sys.setFileTime(f, Sys.time())))`
}
COMMANDS.mkdir = (args) => {
  const { flags, positional } = parseFlags(args, { p: { type: 'boolean' } })
  if (positional.length === 0) return `cat("mkdir: missing operand\\n", file=stderr())`
  const dirs = positional.map(d => `"${escapeR(d)}"`).join(', ')
  return `invisible(sapply(c(${dirs}), dir.create${flags.p ? ', recursive=TRUE' : ''}))`
}
COMMANDS.cp = (args) => {
  const { flags, positional } = parseFlags(args, { r: { type: 'boolean' }, R: { type: 'boolean' }, f: { type: 'boolean' } })
  if (positional.length < 2) return `cat("cp: missing operand\\n", file=stderr())`
  const recursive = flags.r || flags.R
  return `invisible(file.copy("${escapeR(positional[0])}", "${escapeR(positional[1])}"${recursive ? ', recursive=TRUE' : ''}))`
}
COMMANDS.rm = (args) => {
  const { flags, positional } = parseFlags(args, { r: { type: 'boolean' }, R: { type: 'boolean' }, f: { type: 'boolean' }, rf: { type: 'boolean' }, fr: { type: 'boolean' } })
  if (positional.length === 0) return `cat("rm: missing operand\\n", file=stderr())`
  const recursive = flags.r || flags.R || flags.rf || flags.fr
  const files = positional.map(f => `"${escapeR(f)}"`).join(', ')
  if (recursive) return `invisible(unlink(c(${files}), recursive=TRUE))`
  return `invisible(file.remove(c(${files})))`
}
COMMANDS.expr = (args) => {
  const strs = args.map(wordToString)
  const tokens = []
  for (const s of strs) {
    if (s === '+' || s === '-' || s === '/' || s === '%') tokens.push(s)
    else if (s === '*') tokens.push('*')
    else tokens.push(s)
  }
  return `cat(${tokens.join(' ')}, "\\n", sep="")`
}
COMMANDS.ls = (args) => {
  const { flags, positional } = parseFlags(args, { l: { type: 'boolean' }, a: { type: 'boolean' }, '1': { type: 'boolean' } })
  const path = positional[0] || '.'
  return `cat(list.files("${escapeR(path)}"${flags.a ? ', all.files=TRUE' : ''}), sep="\\n")`
}

COMMANDS.read = (args) => {
  const strs = args.map(wordToString)
  let varName = 'REPLY'
  for (const s of strs) { if (!s.startsWith('-')) { varName = s; break } }
  return `${varName} <- readLines(stdin(), n=1)`
}

// Unsupported
for (const cmd of ['ssh', 'scp', 'ping', 'kill', 'sudo']) {
  COMMANDS[cmd] = () => `stop("bash: ${cmd}: command not available in this environment")`
}

// ── AST translation ──────────────────────────────────────
function resolveTestOperand(s) {
  if (s.startsWith('${') && s.endsWith('}')) return s.slice(2, -1)
  if (s.startsWith('$')) return s.slice(1)
  if (/^\d+$/.test(s)) return s
  return `"${escapeR(s)}"`
}
function translateTestCommand(args) {
  const strs = args.map(wordToString).filter(s => s !== ']')
  if (strs.length === 2) {
    const op = strs[0], operand = resolveTestOperand(strs[1])
    switch (op) {
      case '-f': return `file.exists(${operand}) && !file.info(${operand})$isdir`
      case '-d': return `dir.exists(${operand})`
      case '-e': return `file.exists(${operand})`
      case '-z': return `nchar(${operand}) == 0`
      case '-n': return `nchar(${operand}) > 0`
      default: return `{ cat("bash: test: unsupported operator ${escapeR(op)}\\n", file=stderr()); FALSE }`
    }
  }
  if (strs.length === 3) {
    const left = resolveTestOperand(strs[0]), op = strs[1], right = resolveTestOperand(strs[2])
    switch (op) {
      case '=': case '==': return `${left} == ${right}`
      case '!=': return `${left} != ${right}`
      case '-eq': return `as.numeric(${left}) == as.numeric(${right})`
      case '-lt': return `as.numeric(${left}) < as.numeric(${right})`
      case '-gt': return `as.numeric(${left}) > as.numeric(${right})`
      default: return `{ cat("bash: test: unsupported operator ${escapeR(op)}\\n", file=stderr()); FALSE }`
    }
  }
  return '{ cat("bash: test: expression too complex for this environment\\n", file=stderr()); FALSE }'
}
function translateCallExpr(node) {
  const assigns = []
  if (node.Assigns && node.Assigns.length > 0) {
    for (const a of node.Assigns) assigns.push(`${a.Name.Value} <- ${a.Value ? wordToR(a.Value) : '""'}`)
  }
  if (!node.Args || node.Args.length === 0) return assigns.join('\n')
  const cmdName = wordToString(node.Args[0]), args = node.Args.slice(1)
  if (cmdName === '[' || cmdName === 'test') return translateTestCommand(args)
  let result
  if (COMMANDS[cmdName]) result = COMMANDS[cmdName](args)
  else result = `stop("bash: ${escapeR(cmdName)}: command not available in this environment")`
  return assigns.length > 0 ? assigns.join('\n') + '\n' + result : result
}
function translateBinaryCmd(node) {
  if (node.Op === 0xc) {
    const leftR = translateStmt(node.X), yCmd = node.Y.Cmd
    const rightR = yCmd ? translateCmd(yCmd) : ''
    return chainPipe(leftR, rightR)
  }
  const xR = translateStmt(node.X), yR = translateStmt(node.Y)
  if (node.Op === 0xa) return `if (tryCatch({ ${xR}; TRUE }, error=function(e) FALSE)) {\n  ${yR}\n}`
  if (node.Op === 0xb) return `tryCatch(${xR}, error=function(e) ${yR})`
  return `${xR}\n${yR}`
}
function translateCmd(cmd) {
  const type = getNodeType(cmd)
  switch (type) {
    case 'CallExpr': return translateCallExpr(cmd)
    case 'BinaryCmd': return translateBinaryCmd(cmd)
    case 'IfClause': return translateIfClause(cmd)
    case 'ForClause': return translateForClause(cmd)
    case 'WhileClause': {
      // Check for while-read pattern (piped context, no file redirect)
      const wr = detectWhileRead(cmd, [])
      if (wr) return wr
      return `while (${stmtsToR(cmd.Cond)}) {\n  ${stmtsToR(cmd.Do)}\n}`
    }
    case 'DeclClause': {
      const variant = cmd.Variant ? cmd.Variant.Value : ''
      if (cmd.Args) {
        return cmd.Args.map(a => {
          const at = getNodeType(a)
          if (at === 'Assign') {
            const name = a.Name.Value, val = a.Value ? wordToR(a.Value) : '""'
            if (variant === 'export') return `Sys.setenv(${name}=${val})`
            return `${name} <- ${val}`
          }
          return `# ${variant || 'declare'} ${wordToString(a)}`
        }).join('\n')
      }
      return ''
    }
    case 'FuncDecl': return `${cmd.Name.Value} <- function() {\n  ${translateStmt(cmd.Body)}\n}`
    case 'Subshell': return `local({\n  ${stmtsToR(cmd.Stmts)}\n})`
    case 'Block': return `{\n  ${stmtsToR(cmd.Stmts)}\n}`
    default: return `cat("bash: unsupported syntax: ${type}\\n", file=stderr())`
  }
}
function translateIfClause(node) {
  const cond = stmtsToR(node.Cond), then = stmtsToR(node.Then)
  let r = `if (${cond}) {\n  ${then}\n}`
  if (node.Else) {
    const et = getNodeType(node.Else)
    if (et === 'IfClause' && node.Else.Cond && node.Else.Cond.length > 0) {
      // elif
      r += ` else ${translateIfClause(node.Else)}`
    } else if (et === 'IfClause' && (!node.Else.Cond || node.Else.Cond.length === 0)) {
      // plain else — mvdan-sh stores else body in .Then of an IfClause with empty .Cond
      r += ` else {\n  ${stmtsToR(node.Else.Then)}\n}`
    } else {
      r += ` else {\n  ${stmtsToR(node.Else)}\n}`
    }
  }
  return r
}
function translateForClause(node) {
  const loop = node.Loop, lt = getNodeType(loop)
  if (lt === 'WordIter') {
    const varName = loop.Name ? loop.Name.Value : 'i'
    const items = loop.Items ? loop.Items.map(w => {
      const s = wordToString(w); if (s.includes('*') || s.includes('?')) return `Sys.glob("${escapeR(s)}")`; return wordToR(w)
    }) : []
    const hasGlob = loop.Items?.some(w => { const s = wordToString(w); return s.includes('*') || s.includes('?') })
    let iterExpr = items.length === 1 && hasGlob ? items[0] : items.length > 0 ? `c(${items.join(', ')})` : 'list()'
    return `for (${varName} in ${iterExpr}) {\n  ${stmtsToR(node.Do)}\n}`
  }
  return `cat("bash: unsupported for loop type\\n", file=stderr())`
}
function translateStmt(stmt) {
  if (!stmt || !stmt.Cmd) return ''
  const redirs = stmt.Redirs || []

  // ── Detect while-read pattern ──
  if (getNodeType(stmt.Cmd) === 'WhileClause') {
    const wr = detectWhileRead(stmt.Cmd, redirs)
    if (wr) return wr
  }

  // ── Detect heredoc redirects ──
  const heredocRedir = redirs.find(r => r.Op === 0x3d || r.Op === 0x3e)
  if (heredocRedir && heredocRedir.Hdoc) {
    return translateHeredoc(stmt.Cmd, heredocRedir, redirs)
  }

  let r = translateCmd(stmt.Cmd)
  // Handle regular redirections (Op: > is 0x36, >> is 0x37, < is 0x38)
  if (redirs.length > 0) {
    for (const redir of redirs) {
      const target = redir.Word ? wordToString(redir.Word) : ''
      if (target && redir.Op === 0x36) {
        r = `writeLines(capture.output(${r}), "${escapeR(target)}")`
      } else if (target && redir.Op === 0x37) {
        r = `cat(capture.output(${r}), file="${escapeR(target)}", sep="\\n", append=TRUE)`
      } else if (target && redir.Op !== 0x38 && redir.Op !== 0x3d && redir.Op !== 0x3e) {
        r = `writeLines(capture.output(${r}), "${escapeR(target)}")`
      }
    }
  }
  return r
}
function translateHeredoc(cmd, heredocRedir, allRedirs) {
  const hdoc = heredocRedir.Hdoc
  const content = heredocToR(hdoc)
  const writeRedir = allRedirs.find(r => r.Op === 0x36 && r !== heredocRedir)
  const appendRedir = allRedirs.find(r => r.Op === 0x37 && r !== heredocRedir)
  if (writeRedir) {
    const target = wordToString(writeRedir.Word)
    return `writeLines(${content}, "${escapeR(target)}")`
  }
  if (appendRedir) {
    const target = wordToString(appendRedir.Word)
    return `cat(${content}, file="${escapeR(target)}", sep="\\n", append=TRUE)`
  }
  return `cat(${content}, sep="\\n")`
}
function heredocToR(hdocWord) {
  if (!hdocWord || !hdocWord.Parts || hdocWord.Parts.length === 0) return 'character(0)'
  const hasExpansion = hdocWord.Parts.some(p => getNodeType(p) !== 'Lit')
  if (!hasExpansion) {
    const text = hdocWord.Parts.map(p => p.Value).join('')
    const lines = text.replace(/\n$/, '').split('\n')
    if (lines.length === 1) return `"${escapeR(lines[0])}"`
    return `c(${lines.map(l => `"${escapeR(l)}"`).join(', ')})`
  }
  const rExpr = wordToR(hdocWord)
  return `strsplit(sub("\\n$", "", ${rExpr}), "\\n")[[1]]`
}
function detectWhileRead(whileCmd, redirs) {
  if (!whileCmd.Cond || whileCmd.Cond.length !== 1) return null
  const condCmd = whileCmd.Cond[0] ? whileCmd.Cond[0].Cmd : null
  if (!condCmd || getNodeType(condCmd) !== 'CallExpr') return null
  const args = condCmd.Args
  if (!args || args.length === 0) return null
  if (wordToString(args[0]) !== 'read') return null
  const readArgs = args.slice(1).map(a => wordToString(a))
  const varName = readArgs.filter(a => !a.startsWith('-'))[0] || 'REPLY'
  const body = stmtsToR(whileCmd.Do)
  const inputRedir = redirs.find(r => r.Op === 0x38)
  if (inputRedir) {
    const file = wordToString(inputRedir.Word)
    return `for (${varName} in readLines("${escapeR(file)}")) {\n  ${body}\n}`
  }
  return `for (${varName} in ${PIPE_SENTINEL}) {\n  ${body}\n}`
}
function stmtsToR(stmts) {
  if (!stmts || stmts.length === 0) return ''
  return stmts.map(translateStmt).filter(Boolean).join('\n')
}
function bash2r(bashCode) {
  const f = parse(bashCode)
  return stmtsToR(f.Stmts)
}

// ── webR helpers ─────────────────────────────────────────
function collectStdout(output) {
  return output.filter(o => o.type === 'stdout').map(o => o.data).join('\n')
}
function collectStderr(output) {
  return output.filter(o => o.type === 'stderr').map(o => o.data).join('\n')
}

// ── Test suite ───────────────────────────────────────────
const tests = [
  // ── Simple echo ──────────────────────────────
  { bash: 'echo "Hello World"',       expected: 'Hello World' },
  { bash: 'echo -n "no newline"',     expected: 'no newline', noTrailingNewline: true },
  { bash: 'echo "foo bar baz"',       expected: 'foo bar baz' },
  { bash: 'echo ""',                  expected: '' },

  // ── printf ───────────────────────────────────
  { bash: 'printf "%s=%d" name 42',   expected: 'name=42', noTrailingNewline: true },
  { bash: 'printf "hello"',           expected: 'hello', noTrailingNewline: true },

  // ── cat file ─────────────────────────────────
  { bash: 'cat test.txt',             expected: 'alpha\nbeta\ngamma\ndelta' },
  { bash: 'cat numbers.txt',          expected: '3\n1\n4\n1\n5\n9\n2\n6' },

  // ── head / tail ──────────────────────────────
  { bash: 'head -n 2 test.txt',       expected: 'alpha\nbeta' },
  { bash: 'head -n 1 test.txt',       expected: 'alpha' },
  { bash: 'tail -n 2 test.txt',       expected: 'gamma\ndelta' },
  { bash: 'tail -n 1 numbers.txt',    expected: '6' },

  // ── grep ─────────────────────────────────────
  { bash: 'grep "error" log.txt',     expected: 'error: something failed\nerror: another failure' },
  { bash: 'grep -i "ERROR" log.txt',  expected: 'error: something failed\nERROR: critical\nerror: another failure' },
  { bash: 'grep -v "error" log.txt',  expected: 'info: all good\nwarn: check this\nERROR: critical' },
  { bash: 'grep -c "error" log.txt',  expected: '2' },

  // ── wc ───────────────────────────────────────
  { bash: 'wc -l test.txt',           expected: '4 test.txt' },
  { bash: 'wc -l log.txt',            expected: '5 log.txt' },

  // ── sort ─────────────────────────────────────
  { bash: 'sort test.txt',            expected: 'alpha\nbeta\ndelta\ngamma' },
  { bash: 'sort -r test.txt',         expected: 'gamma\ndelta\nbeta\nalpha' },

  // ── sed ──────────────────────────────────────
  { bash: "sed 's/a/A/g' test.txt",   expected: 'AlphA\nbetA\ngAmmA\ndeltA' },
  { bash: "sed 's/alpha/ALPHA/' test.txt", expected: 'ALPHA\nbeta\ngamma\ndelta' },

  // ── basename / dirname ───────────────────────
  { bash: 'basename /home/user/file.txt', expected: 'file.txt' },
  { bash: 'dirname /home/user/file.txt',  expected: '/home/user' },

  // ── seq ──────────────────────────────────────
  { bash: 'seq 5',                    expected: '1\n2\n3\n4\n5' },
  { bash: 'seq 3',                    expected: '1\n2\n3' },

  // ── Pipes ────────────────────────────────────
  { bash: 'echo "hello" | tr "a-z" "A-Z"',  expected: 'HELLO' },
  { bash: 'cat test.txt | grep "a"',          expected: 'alpha\nbeta\ngamma\ndelta' },
  { bash: 'cat test.txt | sort -r',           expected: 'gamma\ndelta\nbeta\nalpha' },
  { bash: 'cat test.txt | head -n 2',         expected: 'alpha\nbeta' },
  { bash: 'cat test.txt | grep "a" | sort',   expected: 'alpha\nbeta\ndelta\ngamma' },
  { bash: 'cat log.txt | grep "error" | sort', expected: 'error: another failure\nerror: something failed' },
  { bash: 'cat csv.txt | cut -d, -f2',        expected: '30\n25\n35' },

  // ── Variables ────────────────────────────────
  { bash: 'x="hello"; echo $x',       expected: 'hello' },
  { bash: 'name="World"; echo "Hello $name"', expected: 'Hello World' },

  // ── Control flow ─────────────────────────────
  { bash: 'if [ -f test.txt ]; then echo "exists"; fi',     expected: 'exists' },
  { bash: 'if [ -f nonexistent.txt ]; then echo "yes"; fi', expected: '' },
  { bash: 'for i in 1 2 3; do echo $i; done',               expected: '1\n2\n3' },

  // ── Redirect ─────────────────────────────────
  { bash: 'echo "written" > out.txt',  expected: '', verify: { file: 'out.txt', content: 'written' } },

  // ══════════════════════════════════════════
  //  NEW TESTS — Coverage expansion
  // ══════════════════════════════════════════

  // ── awk ───────────────────────────────────
  { bash: 'echo "a b c" | awk \'{print $2}\'',       expected: 'b' },
  { bash: 'cat csv.txt | awk -F, \'{print $1}\'',    expected: 'alice\nbob\ncharlie' },
  { bash: 'cat csv.txt | awk -F, \'{print $3}\'',    expected: 'nyc\nsf\nnyc' },

  // ── uniq ──────────────────────────────────
  { bash: 'sort dupes.txt | uniq',                    expected: 'apple\nbanana\ncherry' },

  // ── tr (more) ─────────────────────────────
  { bash: 'echo "Hello World" | tr "A-Z" "a-z"',     expected: 'hello world' },
  { bash: 'echo "hello 123" | tr -d "0-9"',          expected: 'hello ' },

  // ── cut (more) ────────────────────────────
  { bash: 'cat csv.txt | cut -d, -f1',               expected: 'alice\nbob\ncharlie' },
  { bash: 'cat csv.txt | cut -d, -f3',               expected: 'nyc\nsf\nnyc' },

  // ── expr ──────────────────────────────────
  { bash: 'expr 2 + 3',                              expected: '5' },
  { bash: 'expr 10 - 4',                             expected: '6' },

  // ── sed via pipe ──────────────────────────
  { bash: "echo \"Hello World\" | sed 's/World/R/'",  expected: 'Hello R' },
  { bash: "cat test.txt | sed 's/^/>> /'",            expected: '>> alpha\n>> beta\n>> gamma\n>> delta' },

  // ── Longer pipe chains ────────────────────
  { bash: 'cat numbers.txt | sort -n | uniq | head -n 5', expected: '1\n2\n3\n4\n5' },
  { bash: 'cat log.txt | grep -v "info" | grep -v "warn" | sort', expected: 'ERROR: critical\nerror: another failure\nerror: something failed' },
  { bash: "cat csv.txt | awk -F, '{print $2}' | sort -n", expected: '25\n30\n35' },

  // ── && chaining ───────────────────────────
  { bash: 'echo "first" && echo "second"',           expected: 'first\nsecond' },
  { bash: 'true && echo "yes"',                      expected: 'yes' },

  // ── || with error ─────────────────────────
  { bash: 'cat nonexistent_xyz.txt || echo "fallback"', expected: 'fallback' },

  // ── Multi-statement ───────────────────────
  { bash: 'a="hello"; b="world"; echo "$a $b"',      expected: 'hello world' },
  { bash: 'echo "line1"; echo "line2"; echo "line3"', expected: 'line1\nline2\nline3' },
  { bash: 'greeting="Hi"; name="World"; echo "$greeting, $name!"', expected: 'Hi, World!' },

  // ── echo edge cases ───────────────────────
  { bash: 'echo',                                     expected: '' },
  { bash: 'echo "a" "b" "c"',                        expected: 'a b c' },

  // ── piped wc (no filename) ────────────────
  { bash: 'cat test.txt | wc -l',                    expected: '4' },

  // ── Conditional with variables ────────────
  { bash: 'x=5; if [ $x -eq 5 ]; then echo "five"; fi', expected: 'five' },
  { bash: 'x=3; if [ $x -eq 5 ]; then echo "five"; else echo "other"; fi', expected: 'other' },

  // ── sort -n ───────────────────────────────
  { bash: 'sort -n numbers.txt',                     expected: '1\n1\n2\n3\n4\n5\n6\n9' },

  // ── seq with pipes ────────────────────────
  { bash: 'seq 10 | head -n 3',                      expected: '1\n2\n3' },
  { bash: 'seq 10 | tail -n 3',                      expected: '8\n9\n10' },

  // ── Multiple file cat ─────────────────────
  { bash: 'cat test.txt numbers.txt',                expected: 'alpha\nbeta\ngamma\ndelta\n3\n1\n4\n1\n5\n9\n2\n6' },

  // ── File operations (VFS state) ───────────
  { bash: 'touch brand_new.txt',                     expected: '', verify: { file: 'brand_new.txt', exists: true } },
  { bash: 'mkdir -p testdir_e2e/sub',                expected: '', verify: { dir: 'testdir_e2e/sub', exists: true } },
  { bash: 'cp test.txt test_copy.txt',               expected: '', verify: { file: 'test_copy.txt', content: 'alpha\nbeta\ngamma\ndelta' } },
  { bash: 'echo "to_delete" > temp_rm.txt',          expected: '', verify: { file: 'temp_rm.txt', content: 'to_delete' } },
  { bash: 'rm temp_rm.txt',                          expected: '', verify: { file: 'temp_rm.txt', exists: false } },

  // ══════════════════════════════════════════
  //  HEREDOC TESTS
  // ══════════════════════════════════════════

  // ── Simple heredoc (cat << EOF) ─────────
  { bash: 'cat << EOF\nhello world\nEOF',                expected: 'hello world' },
  { bash: 'cat << EOF\nline one\nline two\nline three\nEOF', expected: 'line one\nline two\nline three' },

  // ── Heredoc to file ─────────────────────
  { bash: 'cat << EOF > heredoc_out.txt\nfoo\nbar\nbaz\nEOF', expected: '', verify: { file: 'heredoc_out.txt', content: 'foo\nbar\nbaz' } },

  // ── Heredoc with variable expansion ─────
  { bash: 'name="World"; cat << EOF\nhello $name\nEOF',  expected: 'hello World' },

  // ══════════════════════════════════════════
  //  WHILE READ TESTS
  // ══════════════════════════════════════════

  // ── while read from file ────────────────
  { bash: 'while read line; do echo "$line"; done < test.txt', expected: 'alpha\nbeta\ngamma\ndelta' },

  // ── while read with processing ──────────
  { bash: 'while read line; do echo ">> $line"; done < test.txt', expected: '>> alpha\n>> beta\n>> gamma\n>> delta' },

  // ── piped while read ────────────────────
  { bash: 'seq 3 | while read n; do echo "num: $n"; done', expected: 'num: 1\nnum: 2\nnum: 3' },

  // ══════════════════════════════════════════
  //  GRACEFUL FAILURE TESTS
  // ══════════════════════════════════════════

  // ── Unknown command → stderr error ──────
  { bash: 'foobar --version',                           expected: '', expectStderr: 'bash: foobar: command not available in this environment' },

  // ── Unsupported command → stderr error ──
  { bash: 'ssh user@host',                              expected: '', expectStderr: 'bash: ssh: command not available in this environment' },
  { bash: 'sudo rm -rf /',                              expected: '', expectStderr: 'bash: sudo: command not available in this environment' },

  // ── cat nonexistent file → stderr error ─
  { bash: 'cat this_file_does_not_exist.txt',           expected: '', expectStderr: true },

  // ── LLM recovers via || fallback ────────
  { bash: 'pip install pandas || echo "pip not available, using alternative approach"', expected: 'pip not available, using alternative approach' },
]

// ── Main ─────────────────────────────────────────────────
async function main() {
  const webrDist = nodepath.resolve(__dirname, '../../../pocs/node_modules/webr/dist');
  const { WebR } = require(nodepath.join(webrDist, 'webr.cjs'));
  const distDir = webrDist;
  const baseUrl = pathToFileURL(distDir).href + '/';

  console.log('  Initializing webR...')
  const webR = new WebR({ baseUrl });
  await webR.init();
  console.log('  webR ready.\n')

  const shelter = await new webR.Shelter();

  // Create test fixture files in the VFS
  await shelter.captureR(`
    writeLines(c("alpha", "beta", "gamma", "delta"), "test.txt")
    writeLines(c("3", "1", "4", "1", "5", "9", "2", "6"), "numbers.txt")
    writeLines(c("error: something failed", "info: all good", "warn: check this", "ERROR: critical", "error: another failure"), "log.txt")
    writeLines(c("alice,30,nyc", "bob,25,sf", "charlie,35,nyc"), "csv.txt")
    writeLines(c("apple", "apple", "banana", "cherry", "cherry", "cherry"), "dupes.txt")
  `)

  console.log('\u2554\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2557')
  console.log('\u2551     bash2r E2E: Bash \u2192 R \u2192 webR \u2192 Output Match       \u2551')
  console.log('\u255a\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u255d\n')

  let passed = 0, failed = 0, errors = 0

  for (const t of tests) {
    try {
      const rCode = bash2r(t.bash)
      const result = await shelter.captureR(rCode)
      const stdout = collectStdout(result.output)
      const stderr = collectStderr(result.output)

      // Compare output
      const expected = t.expected
      const match = stdout === expected

      // Check stderr expectation
      let stderrOk = true
      if (t.expectStderr) {
        if (typeof t.expectStderr === 'string') {
          stderrOk = stderr.includes(t.expectStderr)
        } else {
          stderrOk = stderr.length > 0
        }
      }

      if (match && stderrOk) {
        passed++
        console.log(`  \u2713 ${t.bash}`)
      } else {
        failed++
        console.log(`  \u2717 ${t.bash}`)
        if (!match) {
          console.log(`    Expected stdout: ${JSON.stringify(expected)}`)
          console.log(`    Got stdout:      ${JSON.stringify(stdout)}`)
        }
        if (!stderrOk) {
          console.log(`    Expected stderr: ${JSON.stringify(t.expectStderr)}`)
          console.log(`    Got stderr:      ${JSON.stringify(stderr)}`)
        }
        console.log(`    R code:   ${rCode.replace(/\n/g, '\\n').slice(0, 120)}`)
        if (stderr && match) console.log(`    Stderr:   ${stderr}`)
      }

      // Verify file/dir state if specified
      if (t.verify) {
        const v = t.verify
        if (v.content !== undefined) {
          // Check file content matches
          const vr = await shelter.captureR(`cat(readLines("${v.file}"), sep="\\n")`)
          const fileContent = collectStdout(vr.output)
          if (fileContent === v.content) {
            console.log(`    \u2713 File ${v.file} verified`)
          } else {
            failed++
            console.log(`    \u2717 File ${v.file}: expected ${JSON.stringify(v.content)}, got ${JSON.stringify(fileContent)}`)
          }
        } else if (v.exists === true && v.file) {
          // Check file exists
          const vr = await shelter.captureR(`cat(file.exists("${v.file}"), "\\n", sep="")`)
          const exists = collectStdout(vr.output) === 'TRUE'
          if (exists) console.log(`    \u2713 File ${v.file} exists`)
          else { failed++; console.log(`    \u2717 File ${v.file} should exist but doesn't`) }
        } else if (v.exists === false && v.file) {
          // Check file doesn't exist
          const vr = await shelter.captureR(`cat(file.exists("${v.file}"), "\\n", sep="")`)
          const exists = collectStdout(vr.output) === 'TRUE'
          if (!exists) console.log(`    \u2713 File ${v.file} correctly removed`)
          else { failed++; console.log(`    \u2717 File ${v.file} should not exist but does`) }
        } else if (v.exists === true && v.dir) {
          // Check directory exists
          const vr = await shelter.captureR(`cat(dir.exists("${v.dir}"), "\\n", sep="")`)
          const exists = collectStdout(vr.output) === 'TRUE'
          if (exists) console.log(`    \u2713 Dir ${v.dir} exists`)
          else { failed++; console.log(`    \u2717 Dir ${v.dir} should exist but doesn't`) }
        }
      }
    } catch (e) {
      // R errors (stop() or runtime errors) throw JS exceptions from captureR.
      // If the test expects stderr/error output, check if the error message matches.
      if (t.expectStderr && t.expected === '') {
        const errMsg = e.message || ''
        let stderrMatch = false
        if (typeof t.expectStderr === 'string') {
          stderrMatch = errMsg.includes(t.expectStderr)
        } else {
          stderrMatch = errMsg.length > 0
        }
        if (stderrMatch) {
          passed++
          console.log(`  \u2713 ${t.bash}`)
        } else {
          failed++
          console.log(`  \u2717 ${t.bash}`)
          console.log(`    Expected stderr: ${JSON.stringify(t.expectStderr)}`)
          console.log(`    Got error:       ${errMsg}`)
        }
      } else {
        errors++
        console.log(`  \u2717 ${t.bash}`)
        console.log(`    ERROR: ${e.message}`)
      }
    }
  }

  console.log(`\n  \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500`)
  console.log(`  Results: ${passed} passed, ${failed} failed, ${errors} errors`)
  console.log(`  Total:   ${tests.length} tests\n`)

  shelter.purge();
  process.exit(failed > 0 || errors > 0 ? 1 : 0);
}

main().catch(e => { console.error('Fatal:', e); process.exit(1) });
