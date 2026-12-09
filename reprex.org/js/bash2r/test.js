#!/usr/bin/env node
// test.js — Node.js test harness for bash2r
// Loads mvdan-sh directly (CommonJS) and runs all command tests.
//
// Since the modules use ES imports, this test file re-implements
// the translation pipeline using CommonJS require for Node.js testing.

const sh = require('../../lib/js/mvdan-sh.js')
const syntax = sh.syntax
const parser = syntax.NewParser()

// ── Parser abstraction ───────────────────────────────────
function getNodeType(node) { return syntax.NodeType(node) }
function parse(code) { return parser.Parse(code, 'input.sh') }

// ── Quoting helpers ──────────────────────────────────────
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
    case 'ArithmExp': return arithmNodeToR(part.X)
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

// ── Arithmetic ───────────────────────────────────────────
function arithmNodeToR(node) {
  if (!node) return '0'
  const type = getNodeType(node)
  switch (type) {
    case 'BinaryArithm': {
      const left = arithmNodeToR(node.X)
      const right = arithmNodeToR(node.Y)
      return `(${left} + ${right})` // simplified
    }
    case 'Word': {
      if (node.Parts && node.Parts.length === 1) {
        const pt = getNodeType(node.Parts[0])
        if (pt === 'Lit') return node.Parts[0].Value
        if (pt === 'ParamExp') return node.Parts[0].Param.Value
      }
      return '0'
    }
    default: return '0'
  }
}

// ── Pipe sentinel ────────────────────────────────────────
const PIPE_SENTINEL = '__PIPE_IN__'

/**
 * Extract the data expression from a cat() wrapped R expression.
 * e.g. 'cat(readLines("file"), sep="\\n")' → 'readLines("file")'
 * e.g. 'cat(grep("x", readLines("f"), value=TRUE), sep="\\n")' → 'grep("x", readLines("f"), value=TRUE)'
 * Non-cat expressions are returned as-is.
 */
function extractDataExpr(rCode) {
  // Match cat(..., sep="\\n") pattern — extract the first argument
  const m = rCode.match(/^cat\((.*),\s*sep="\\n"\)$/)
  if (m) return m[1]
  // Match cat(..., "\\n") — echo pattern
  const m2 = rCode.match(/^cat\((.*),\s*"\\n"\)$/)
  if (m2) return m2[1]
  // Block expressions that end with cat — extract from those too
  // But for complex blocks, just return as-is
  return rCode
}

function chainPipe(leftR, rightR) {
  // Extract the data expression from the left side
  // (strip the cat() wrapper so it can be used as input data)
  const leftData = extractDataExpr(leftR)

  if (rightR.includes(PIPE_SENTINEL)) {
    return rightR.replace(new RegExp(PIPE_SENTINEL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), `(${leftData})`)
  }
  return `${leftData} |>\n  (\\(.) ${rightR})()`
}

// ── Flag parser ──────────────────────────────────────────
function parseFlags(args, spec) {
  const strs = args.map(wordToString)
  const flags = {}
  const positional = []
  const rawPositional = []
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
      const eqIdx = arg.indexOf('='); const flagStr = arg.slice(0, eqIdx); const value = arg.slice(eqIdx+1)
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
        const charFlag = `-${arg[c]}`; const name = lookup[charFlag]
        if (name) { const s = spec[name]; if (s.type === 'boolean') { flags[name] = true; consumed = true } else { const rest = arg.slice(c+1); if (rest) flags[name] = rest; else if (i+1 < strs.length) flags[name] = strs[++i]; consumed = true; break } } else { consumed = false; break }
      }
      if (consumed) continue
    }
    positional.push(arg)
    rawPositional.push(args[i])
  }
  return { flags, positional, raw: rawPositional }
}

// ── All command translators ──────────────────────────────

const COMMANDS = {}

// --- File Ops ---
COMMANDS.cat = (args) => {
  if (args.length === 0) return `cat(${PIPE_SENTINEL}, sep="\\n")`
  const { positional, raw } = parseFlags(args, { n: { type: 'boolean' } })
  if (positional.length === 0) return `cat(${PIPE_SENTINEL}, sep="\\n")`
  if (positional.length === 1) return `cat(readLines(${wordToR(raw[0])}), sep="\\n")`
  const reads = raw.map(f => `readLines(${wordToR(f)})`).join(', ')
  return `cat(c(${reads}), sep="\\n")`
}

COMMANDS.ls = (args) => {
  const { flags, positional } = parseFlags(args, { l: { type: 'boolean' }, a: { type: 'boolean' }, la: { type: 'boolean' }, al: { type: 'boolean' }, R: { type: 'boolean' } })
  const path = positional[0] || '.'
  const long = flags.l || flags.la || flags.al
  const all = flags.a || flags.la || flags.al
  if (long) {
    return `{ .files <- list.files("${escapeR(path)}", full.names=TRUE${all ? ', all.files=TRUE' : ''}); .info <- file.info(.files); .perms <- ifelse(.info$isdir, "d", "-"); .sizes <- format(.info$size, width=8, justify="right"); .dates <- format(.info$mtime, "%b %d %H:%M"); cat(paste(.perms, .sizes, .dates, basename(.files)), sep="\\n") }`
  }
  return `cat(list.files("${escapeR(path)}"${all ? ', all.files=TRUE' : ''}), sep="\\n")`
}

COMMANDS.cp = (args) => {
  const { flags, positional } = parseFlags(args, { r: { type: 'boolean' }, R: { type: 'boolean' }, f: { type: 'boolean' } })
  if (positional.length < 2) return `cat("cp: missing operand\\n", file=stderr())`
  return `file.copy("${escapeR(positional[0])}", "${escapeR(positional[1])}"${flags.r || flags.R ? ', recursive=TRUE' : ''})`
}

COMMANDS.mv = (args) => {
  const { positional } = parseFlags(args, { f: { type: 'boolean' } })
  if (positional.length < 2) return `cat("mv: missing operand\\n", file=stderr())`
  return `file.rename("${escapeR(positional[0])}", "${escapeR(positional[1])}")`
}

COMMANDS.rm = (args) => {
  const { flags, positional } = parseFlags(args, { r: { type: 'boolean' }, R: { type: 'boolean' }, f: { type: 'boolean' }, rf: { type: 'boolean' }, fr: { type: 'boolean' } })
  if (positional.length === 0) return `cat("rm: missing operand\\n", file=stderr())`
  const files = positional.map(f => `"${escapeR(f)}"`).join(', ')
  if (flags.r || flags.R || flags.rf || flags.fr) return `unlink(c(${files}), recursive=TRUE)`
  return `file.remove(c(${files}))`
}

COMMANDS.mkdir = (args) => {
  const { flags, positional } = parseFlags(args, { p: { type: 'boolean' } })
  if (positional.length === 0) return `cat("mkdir: missing operand\\n", file=stderr())`
  return `invisible(sapply(c(${positional.map(d => `"${escapeR(d)}"`).join(', ')}), dir.create${flags.p ? ', recursive=TRUE' : ''}))`
}

COMMANDS.touch = (args) => {
  const { positional } = parseFlags(args, {})
  if (positional.length === 0) return `cat("touch: missing operand\\n", file=stderr())`
  return `invisible(sapply(c(${positional.map(f => `"${escapeR(f)}"`).join(', ')}), function(f) if (!file.exists(f)) file.create(f) else Sys.setFileTime(f, Sys.time())))`
}

COMMANDS.chmod = (args) => {
  const strs = args.map(wordToString).filter(s => !s.startsWith('-'))
  if (strs.length < 2) return `cat("chmod: missing operand\\n", file=stderr())`
  return `invisible(Sys.chmod("${escapeR(strs[1])}", "${escapeR(strs[0])}"))`
}

COMMANDS.find = (args) => {
  const strs = args.map(wordToString)
  let path = '.', name = null, type = null
  for (let i = 0; i < strs.length; i++) {
    if (strs[i] === '-name') name = strs[++i]
    else if (strs[i] === '-type') type = strs[++i]
    else if (!strs[i].startsWith('-')) path = strs[i]
  }
  let pattern = name ? name.replace(/\./g, '\\\\.').replace(/\*/g, '.*').replace(/\?/g, '.') : null
  let r = `list.files("${escapeR(path)}"${pattern ? `, pattern="${escapeR(pattern)}"` : ''}, recursive=TRUE, full.names=TRUE)`
  if (type === 'f') r = `{ .f <- ${r}; .f[!file.info(.f)$isdir] }`
  else if (type === 'd') r = `{ .f <- ${r}; .f[file.info(.f)$isdir] }`
  return `cat(${r}, sep="\\n")`
}

COMMANDS.ln = (args) => {
  const { flags, positional } = parseFlags(args, { s: { type: 'boolean' }, f: { type: 'boolean' } })
  if (positional.length < 2) return `cat("ln: missing operand\\n", file=stderr())`
  return flags.s ? `file.symlink("${escapeR(positional[0])}", "${escapeR(positional[1])}")` : `file.link("${escapeR(positional[0])}", "${escapeR(positional[1])}")`
}

COMMANDS.basename = (args) => {
  const strs = args.map(wordToString)
  if (strs.length === 0) return `cat("basename: missing operand\\n", file=stderr())`
  let r = `basename("${escapeR(strs[0])}")`
  if (strs[1]) r = `sub("${escapeR(strs[1])}$", "", ${r})`
  return `cat(${r}, "\\n")`
}

COMMANDS.dirname = (args) => {
  const strs = args.map(wordToString)
  return `cat(dirname("${escapeR(strs[0] || '')}"), "\\n")`
}

COMMANDS.realpath = (args) => {
  const strs = args.map(wordToString)
  return `cat(normalizePath("${escapeR(strs[0] || '.')}"), "\\n")`
}

COMMANDS.mktemp = (args) => {
  const strs = args.map(wordToString)
  if (strs.includes('-d')) return `{ .d <- tempdir(); cat(.d, "\\n") }`
  return `{ .f <- tempfile(); file.create(.f); cat(.f, "\\n") }`
}

COMMANDS.stat = (args) => {
  const strs = args.map(wordToString).filter(s => !s.startsWith('-'))
  const file = strs[0] || ''
  return `{ .i <- file.info("${escapeR(file)}"); cat(paste0("  File: ", "${escapeR(file)}"), "\\n"); cat(paste0("  Size: ", .i$size), "\\n"); cat(paste0("Modify: ", .i$mtime), "\\n") }`
}

COMMANDS.du = (args) => {
  const strs = args.map(wordToString)
  const path = strs.filter(s => !s.startsWith('-'))[0] || '.'
  return `{ .files <- list.files("${escapeR(path)}", recursive=TRUE, full.names=TRUE); .total <- sum(file.size(.files), na.rm=TRUE); cat(.total, "\\t", "${escapeR(path)}", "\\n") }`
}

// --- Text ---
COMMANDS.echo = (args) => {
  if (args.length === 0) return 'cat("\\n")'
  const strs = args.map(wordToString)
  let startIdx = 0, noNewline = false
  if (strs[0] === '-n') { noNewline = true; startIdx = 1 }
  if (strs[0] === '-e') { startIdx = 1 }
  const rArgs = args.slice(startIdx).map(wordToR)
  return `cat(${rArgs.join(', ')}${noNewline ? '' : ', "\\n"'})`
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
  if (flags.q) return `invisible(any(grepl("${escapeR(pattern)}", ${input}${ic})))`
  if (flags.c) return `cat(length(grep("${escapeR(pattern)}", ${input}${ic}${inv})), "\\n")`
  if (flags.o) return `cat(unlist(regmatches(${input}, gregexpr("${escapeR(pattern)}", ${input}${ic}))), sep="\\n")`
  return `cat(grep("${escapeR(pattern)}", ${input}, value=TRUE${ic}${inv}), sep="\\n")`
}

COMMANDS.sed = (args) => {
  const strs = args.map(wordToString)
  let expr = null, inPlace = false
  const files = []
  for (let i = 0; i < strs.length; i++) {
    if (strs[i] === '-i') inPlace = true
    else if (strs[i] === '-e') expr = strs[++i]
    else if (strs[i].match(/^s[\/|#]/)) expr = strs[i]
    else if (!strs[i].startsWith('-')) files.push(strs[i])
  }
  if (!expr) return `cat("sed: no expression\\n", file=stderr())`
  const sep = expr[1]
  const parts = expr.split(sep)
  const pattern = escapeR(parts[1] || ''), replacement = escapeR(parts[2] || '')
  const fn = parts[3]?.includes('g') ? 'gsub' : 'sub'
  const input = files.length > 0 ? `readLines("${escapeR(files[0])}")` : PIPE_SENTINEL
  if (inPlace && files.length > 0) return `{ .lines <- readLines("${escapeR(files[0])}"); writeLines(${fn}("${pattern}", "${replacement}", .lines), "${escapeR(files[0])}") }`
  return `cat(${fn}("${pattern}", "${replacement}", ${input}), sep="\\n")`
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
  if (printMatch) return `cat(sapply(strsplit(${input}, ${sep}), function(x) x[${printMatch[1]}]), sep="\\n")`
  if (/^\{?\s*print(\s+\$0)?\s*\}?$/.test(program)) return `cat(${input}, sep="\\n")`
  const filterPrint = program.match(/^\/(.+)\/\s*\{?\s*print(\s+\$0)?\s*\}?$/)
  if (filterPrint) return `cat(grep("${escapeR(filterPrint[1])}", ${input}, value=TRUE), sep="\\n")`
  if (/END\s*\{\s*print\s+NR\s*\}/.test(program)) return `cat(length(${input}), "\\n")`
  return `cat("bash: awk: complex awk programs are not fully supported\\n", file=stderr())`
}

COMMANDS.cut = (args) => {
  const { flags } = parseFlags(args, { d: { type: 'value', default: '\t' }, f: { type: 'value' }, c: { type: 'value' } })
  if (flags.c) {
    const range = flags.c
    if (range.includes('-')) { const [s,e] = range.split('-').map(Number); return e ? `cat(substr(${PIPE_SENTINEL}, ${s}, ${e}), sep="\\n")` : `cat(substring(${PIPE_SENTINEL}, ${s}), sep="\\n")` }
    return `cat(substr(${PIPE_SENTINEL}, ${range}, ${range}), sep="\\n")`
  }
  if (flags.f) {
    const fieldIdx = parseInt(flags.f)
    return `cat(sapply(strsplit(${PIPE_SENTINEL}, "${escapeR(flags.d)}"), function(x) x[${fieldIdx}]), sep="\\n")`
  }
  return `cat(${PIPE_SENTINEL}, sep="\\n")`
}

COMMANDS.sort = (args) => {
  const { flags, positional, raw } = parseFlags(args, { r: { type: 'boolean' }, n: { type: 'boolean' }, u: { type: 'boolean' } })
  const input = positional.length > 0 ? `readLines(${wordToR(raw[0])})` : PIPE_SENTINEL
  let expr = flags.n ? `sort(as.numeric(${input}), na.last=TRUE${flags.r ? ', decreasing=TRUE' : ''})` : `sort(${input}${flags.r ? ', decreasing=TRUE' : ''})`
  if (flags.u) expr = `unique(${expr})`
  return `cat(${expr}, sep="\\n")`
}

COMMANDS.uniq = (args) => {
  const { flags, positional } = parseFlags(args, { c: { type: 'boolean' }, d: { type: 'boolean' } })
  const input = positional.length > 0 ? `readLines("${escapeR(positional[0])}")` : PIPE_SENTINEL
  if (flags.c) return `{ .x <- rle(${input}); cat(paste0(formatC(.x$lengths, width=7), " ", .x$values), sep="\\n") }`
  if (flags.d) return `{ .x <- rle(${input}); cat(.x$values[.x$lengths > 1], sep="\\n") }`
  return `{ .x <- rle(${input}); cat(.x$values, sep="\\n") }`
}

COMMANDS.tr = (args) => {
  const strs = args.map(wordToString)
  let delete_ = false; const sets = []
  for (let i = 0; i < strs.length; i++) { if (strs[i] === '-d') delete_ = true; else sets.push(strs[i]) }
  const set1 = sets[0] || '', set2 = sets[1] || ''
  if (set1 === 'a-z' && set2 === 'A-Z') return `cat(toupper(${PIPE_SENTINEL}), sep="\\n")`
  if (set1 === 'A-Z' && set2 === 'a-z') return `cat(tolower(${PIPE_SENTINEL}), sep="\\n")`
  if (delete_) return `cat(gsub("[${escapeR(set1)}]", "", ${PIPE_SENTINEL}), sep="\\n")`
  return `cat(chartr("${escapeR(set1)}", "${escapeR(set2)}", ${PIPE_SENTINEL}), sep="\\n")`
}

COMMANDS.wc = (args) => {
  const { flags, positional, raw } = parseFlags(args, { l: { type: 'boolean' }, w: { type: 'boolean' }, c: { type: 'boolean' } })
  const fileR = positional.length > 0 ? wordToR(raw[0]) : null
  const input = fileR ? `readLines(${fileR})` : PIPE_SENTINEL
  const fnameR = fileR || '""'
  if (flags.l) return `cat(length(${input}), ${fnameR}, "\\n")`
  if (flags.w) return `cat(sum(lengths(strsplit(${input}, "\\\\s+"))), ${fnameR}, "\\n")`
  return `cat(length(${input}), ${fnameR}, "\\n")`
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

COMMANDS.printf = (args) => {
  const strs = args.map(wordToString)
  if (strs.length === 0) return ''
  const fmt = strs[0]
  const fmtArgs = strs.slice(1).map(a => /^\d+(\.\d+)?$/.test(a) ? a : `"${escapeR(a)}"`)
  if (fmtArgs.length > 0) return `cat(sprintf("${escapeR(fmt)}", ${fmtArgs.join(', ')}))`
  return `cat("${escapeR(fmt)}")`
}

COMMANDS.tee = (args) => {
  const { flags, positional } = parseFlags(args, { a: { type: 'boolean' } })
  if (positional.length === 0) return `cat(${PIPE_SENTINEL}, sep="\\n")`
  return `{ .x <- ${PIPE_SENTINEL}; writeLines(.x, "${escapeR(positional[0])}"); cat(.x, sep="\\n") }`
}

COMMANDS.diff = (args) => {
  const { flags, positional } = parseFlags(args, { u: { type: 'boolean' }, q: { type: 'boolean' } })
  if (positional.length < 2) return `cat("diff: missing operand\\n", file=stderr())`
  if (flags.q) return `{ .a <- readLines("${escapeR(positional[0])}"); .b <- readLines("${escapeR(positional[1])}"); if (!identical(.a, .b)) cat("Files ${escapeR(positional[0])} and ${escapeR(positional[1])} differ\\n") }`
  return `{ .a <- readLines("${escapeR(positional[0])}"); .b <- readLines("${escapeR(positional[1])}"); .d <- which(.a != .b); for (.i in .d) { cat(paste0("< ", .a[.i]), "\\n"); cat("---\\n"); cat(paste0("> ", .b[.i]), "\\n") } }`
}

// --- Data ---
COMMANDS.jq = (args) => {
  const strs = args.map(wordToString)
  let rawOutput = false, filter = null
  const files = []
  for (let i = 0; i < strs.length; i++) {
    if (strs[i] === '-r' || strs[i] === '--raw-output') rawOutput = true
    else if (!strs[i].startsWith('-') && filter === null) filter = strs[i]
    else if (!strs[i].startsWith('-')) files.push(strs[i])
  }
  const source = files.length > 0 ? `readLines("${escapeR(files[0])}")` : PIPE_SENTINEL
  if (!filter || filter === '.') return `cat(jsonlite::toJSON(jsonlite::fromJSON(paste(${source}, collapse="\\n")), auto_unbox=TRUE, pretty=TRUE), "\\n")`
  const input = files.length > 0 ? `paste(readLines("${escapeR(files[0])}"), collapse="\\n")` : `paste(${PIPE_SENTINEL}, collapse="\\n")`
  // Simple .key access
  if (/^\.[a-zA-Z_][\w.]*$/.test(filter)) {
    const keys = filter.slice(1).split('.')
    let expr = `jsonlite::fromJSON(${input})`
    for (const k of keys) expr = `${expr}[["${k}"]]`
    if (rawOutput) return `cat(as.character(${expr}), sep="\\n")`
    return `cat(jsonlite::toJSON(${expr}, auto_unbox=TRUE, pretty=TRUE), "\\n")`
  }
  if (filter === '.[]') {
    const expr = `unlist(jsonlite::fromJSON(${input}))`
    if (rawOutput) return `cat(as.character(${expr}), sep="\\n")`
    return `cat(jsonlite::toJSON(${expr}, auto_unbox=TRUE, pretty=TRUE), "\\n")`
  }
  if (filter === 'length') return `cat(length(jsonlite::fromJSON(${input})), "\\n")`
  if (filter === 'keys') return `cat(names(jsonlite::fromJSON(${input})), sep="\\n")`
  return `cat(jsonlite::toJSON(jsonlite::fromJSON(${input}), auto_unbox=TRUE, pretty=TRUE), "\\n")`
}

COMMANDS.expr = (args) => {
  const strs = args.map(wordToString)
  const tokens = strs.map(s => s === '*' ? '*' : s)
  return `cat(${tokens.join(' ')}, "\\n")`
}

COMMANDS.bc = () => `cat(eval(parse(text=gsub("\\\\^", "**", ${PIPE_SENTINEL}))), "\\n")`

// --- Network ---
COMMANDS.curl = (args) => {
  const strs = args.map(wordToString)
  let url = '', output = null
  for (let i = 0; i < strs.length; i++) {
    if (strs[i] === '-o' || strs[i] === '--output') output = strs[++i]
    else if (strs[i] === '-s' || strs[i] === '--silent' || strs[i] === '-L') {}
    else if (!strs[i].startsWith('-')) url = strs[i]
  }
  if (output) return `download.file("${escapeR(url)}", "${escapeR(output)}", quiet=TRUE)`
  return `cat(readLines(url("${escapeR(url)}")), sep="\\n")`
}

COMMANDS.wget = (args) => {
  const { flags, positional } = parseFlags(args, { O: { type: 'value' }, q: { type: 'boolean' } })
  if (positional.length === 0) return `cat("wget: missing URL\\n", file=stderr())`
  return `download.file("${escapeR(positional[0])}", "${escapeR(flags.O || 'index.html')}", quiet=TRUE)`
}

// --- System ---
COMMANDS.cd = (args) => {
  if (args.length === 0) return 'setwd(Sys.getenv("HOME"))'
  return `setwd("${escapeR(wordToString(args[0]))}")`
}
COMMANDS.pwd = () => 'cat(getwd(), "\\n")'
COMMANDS.date = (args) => {
  if (!args || args.length === 0) return 'cat(format(Sys.time(), "%a %b %d %H:%M:%S %Z %Y"), "\\n")'
  const strs = args.map(wordToString)
  const fmt = strs.find(s => s.startsWith('+'))
  if (fmt) return `cat(format(Sys.time(), "${escapeR(fmt.slice(1))}"), "\\n")`
  return 'cat(format(Sys.time(), "%a %b %d %H:%M:%S %Z %Y"), "\\n")'
}
COMMANDS.sleep = (args) => `Sys.sleep(${args.length > 0 ? wordToString(args[0]) : '1'})`
COMMANDS.env = () => '{ .e <- Sys.getenv(); cat(paste0(names(.e), "=", .e), sep="\\n") }'
COMMANDS.export = (args) => {
  const strs = args.map(wordToString)
  return strs.filter(s => s.includes('=')).map(s => { const [k,...v] = s.split('='); return `Sys.setenv(${k}="${escapeR(v.join('='))}")` }).join('; ') || ''
}
COMMANDS.which = (args) => `cat(Sys.which("${escapeR(wordToString(args[0] || { Parts: [] }))}"), "\\n")`
COMMANDS.whoami = () => 'cat(Sys.getenv("USER"), "\\n")'
COMMANDS.uname = (args) => {
  if (!args || args.length === 0) return 'cat(Sys.info()["sysname"], "\\n")'
  const strs = args.map(wordToString)
  if (strs.includes('-a')) return 'cat(paste(Sys.info()[c("sysname","nodename","release","version","machine")], collapse=" "), "\\n")'
  return 'cat(Sys.info()["sysname"], "\\n")'
}
COMMANDS.hostname = () => 'cat(Sys.info()["nodename"], "\\n")'
COMMANDS.seq = (args) => {
  const strs = args.map(wordToString)
  if (strs.length === 1) return `cat(seq_len(${strs[0]}), sep="\\n")`
  if (strs.length === 2) return `cat(seq(${strs[0]}, ${strs[1]}), sep="\\n")`
  return `cat(seq(${strs[0]}, ${strs[2]}, by=${strs[1]}), sep="\\n")`
}
COMMANDS.read = (args) => {
  const strs = args.map(wordToString)
  let varName = 'REPLY'
  for (let i = 0; i < strs.length; i++) { if (strs[i] === '-p') i++; else if (!strs[i].startsWith('-')) varName = strs[i] }
  return `${varName} <- readline()`
}
COMMANDS.exit = (args) => {
  const code = args.length > 0 ? wordToString(args[0]) : '0'
  return code === '0' ? 'quit(save="no")' : `stop("Exit code: ${code}")`
}
COMMANDS.source = (args) => `source("${escapeR(wordToString(args[0] || { Parts: [] }))}")`
COMMANDS.true = () => 'invisible(TRUE)'
COMMANDS.false = () => 'invisible(FALSE)'
COMMANDS.id = () => '{ cat(paste0("uid=", Sys.getenv("UID"), "(", Sys.getenv("USER"), ")"), "\\n") }'

// Unsupported
for (const cmd of ['ssh', 'scp', 'ping', 'nc', 'kill', 'ps', 'sudo', 'nohup', 'jobs', 'bg', 'fg', 'wait', 'timeout', 'df', 'alias']) {
  COMMANDS[cmd] = () => `cat("bash: ${cmd}: command not available in this environment\\n", file=stderr())`
}

// ── Test command ─────────────────────────────────────────
function resolveTestOperand(s) {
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
      case '!': return `!(${operand})`
      default: return `{ cat("bash: test: unsupported operator ${escapeR(op)}\\n", file=stderr()); FALSE }`
    }
  }
  if (strs.length === 3) {
    const left = resolveTestOperand(strs[0]), op = strs[1], right = resolveTestOperand(strs[2])
    switch (op) {
      case '=': case '==': return `${left} == ${right}`
      case '!=': return `${left} != ${right}`
      case '-eq': return `as.numeric(${left}) == as.numeric(${right})`
      case '-ne': return `as.numeric(${left}) != as.numeric(${right})`
      case '-lt': return `as.numeric(${left}) < as.numeric(${right})`
      case '-le': return `as.numeric(${left}) <= as.numeric(${right})`
      case '-gt': return `as.numeric(${left}) > as.numeric(${right})`
      case '-ge': return `as.numeric(${left}) >= as.numeric(${right})`
      default: return `{ cat("bash: test: unsupported operator ${escapeR(op)}\\n", file=stderr()); FALSE }`
    }
  }
  return '{ cat("bash: test: expression too complex for this environment\\n", file=stderr()); FALSE }'
}

// ── Core AST translation ────────────────────────────────

function translateCallExpr(node) {
  const assigns = []
  if (node.Assigns && node.Assigns.length > 0) {
    for (const a of node.Assigns) {
      assigns.push(`${a.Name.Value} <- ${a.Value ? wordToR(a.Value) : '""'}`)
    }
  }
  if (!node.Args || node.Args.length === 0) return assigns.join('\n')
  const cmdName = wordToString(node.Args[0])
  const args = node.Args.slice(1)
  if (cmdName === '[' || cmdName === 'test') return translateTestCommand(args)
  let result
  if (COMMANDS[cmdName]) result = COMMANDS[cmdName](args)
  else result = `cat("bash: ${escapeR(cmdName)}: command not available in this environment\\n", file=stderr())`
  return assigns.length > 0 ? assigns.join('\n') + '\n' + result : result
}

function translateBinaryCmd(node) {
  if (node.Op === 0xc) { // Pipe
    const leftR = translateStmt(node.X)
    const yCmd = node.Y.Cmd
    const rightR = yCmd ? translateCmd(yCmd) : ''
    let result = chainPipe(leftR, rightR)
    if (node.Y.Redirs && node.Y.Redirs.length > 0) {
      for (const redir of node.Y.Redirs) {
        const target = redir.Word ? wordToString(redir.Word) : ''
        if (target) result = `writeLines(capture.output(${result}), "${escapeR(target)}")`
      }
    }
    return result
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
    case 'WhileClause': return translateWhileClause(cmd)
    case 'CaseClause': return translateCaseClause(cmd)
    case 'TestClause': return translateTestClause(cmd)
    case 'FuncDecl': return translateFuncDecl(cmd)
    case 'Subshell': return `local({\n  ${stmtsToR(cmd.Stmts)}\n})`
    case 'Block': return `{\n  ${stmtsToR(cmd.Stmts)}\n}`
    case 'DeclClause': {
      // export, local, declare, readonly
      // cmd.Variant.Value = "export" / "local" / "declare" / "readonly"
      // cmd.Args = array of Assign nodes (Name.Value, Value with Parts)
      const variant = cmd.Variant ? cmd.Variant.Value : ''
      if (cmd.Args) {
        return cmd.Args.map(a => {
          const assignType = getNodeType(a)
          if (assignType === 'Assign') {
            const name = a.Name.Value
            const val = a.Value ? wordToR(a.Value) : '""'
            if (variant === 'export') return `Sys.setenv(${name}=${val})`
            return `${name} <- ${val}`
          }
          // Word arg (e.g. export -n, declare -x)
          const s = wordToString(a)
          return `# ${variant || 'declare'} ${s}`
        }).join('\n')
      }
      return ''
    }
    default: return `cat("bash: unsupported syntax: ${type}\\n", file=stderr())`
  }
}

function translateIfClause(node) {
  const cond = stmtsToR(node.Cond), then = stmtsToR(node.Then)
  let r = `if (${cond}) {\n  ${then}\n}`
  if (node.Else) {
    const elseType = getNodeType(node.Else)
    if (elseType === 'IfClause') r += ` else ${translateIfClause(node.Else)}`
    else r += ` else {\n  ${stmtsToR(node.Else)}\n}`
  }
  return r
}

function translateForClause(node) {
  const loop = node.Loop, loopType = getNodeType(loop)
  if (loopType === 'WordIter') {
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

function translateWhileClause(node) {
  return `while (${stmtsToR(node.Cond)}) {\n  ${stmtsToR(node.Do)}\n}`
}

function translateCaseClause(node) {
  const word = wordToR(node.Word)
  let r = `switch(${word},\n`
  if (node.Items) for (const item of node.Items) {
    const patterns = item.Patterns ? item.Patterns.map(wordToString) : []
    const body = stmtsToR(item.Stmts)
    for (const pat of patterns) {
      if (pat === '*') r += `  ${body}\n`
      else r += `  "${escapeR(pat)}" = ${body},\n`
    }
  }
  return r + ')'
}

function translateTestClause(node) { return translateTestExpr(node.X) }
function translateTestExpr(node) {
  const type = getNodeType(node)
  if (type === 'BinaryTest') {
    const x = translateTestExpr(node.X), y = translateTestExpr(node.Y)
    return `${x} == ${y}` // simplified
  }
  if (type === 'UnaryTest') return `file.exists(${translateTestExpr(node.X)})`
  if (type === 'Word') return wordToR(node)
  return `{ cat("bash: [[ ]]: unsupported test expression\\n", file=stderr()); FALSE }`
}
function translateFuncDecl(node) { return `${node.Name.Value} <- function() {\n  ${translateStmt(node.Body)}\n}` }

function translateStmt(stmt) {
  if (!stmt || !stmt.Cmd) return ''
  let r = translateCmd(stmt.Cmd)
  if (stmt.Redirs && stmt.Redirs.length > 0) {
    for (const redir of stmt.Redirs) {
      const target = redir.Word ? wordToString(redir.Word) : ''
      if (target) r = `writeLines(capture.output(${r}), "${escapeR(target)}")`
    }
  }
  return r
}

function stmtsToR(stmts) {
  if (!stmts || stmts.length === 0) return ''
  return stmts.map(translateStmt).filter(Boolean).join('\n')
}

// ── Main entry ───────────────────────────────────────────
function bash2r(bashCode) {
  const f = parse(bashCode)
  return stmtsToR(f.Stmts)
}

// ── Test suite ───────────────────────────────────────────
const tests = [
  // File ops
  { bash: 'echo "Hello World"', expect: /cat\("Hello World", "\\n"\)/ },
  { bash: 'echo -n "no newline"', expect: /cat\("no newline"\)/ },
  { bash: 'cat file.txt', expect: /readLines\("file.txt"\).*sep="\\n"/ },
  { bash: 'ls', expect: /list\.files/ },
  { bash: 'ls -la', expect: /file\.info/ },
  { bash: 'cp src.txt dst.txt', expect: /file\.copy/ },
  { bash: 'mv old.txt new.txt', expect: /file\.rename/ },
  { bash: 'rm -rf build/', expect: /unlink.*recursive=TRUE/ },
  { bash: 'mkdir -p src/components', expect: /dir\.create.*recursive=TRUE/ },
  { bash: 'touch newfile.txt', expect: /file\.create|Sys\.setFileTime/ },
  { bash: 'chmod 755 script.sh', expect: /Sys\.chmod/ },
  { bash: 'find . -name "*.js"', expect: /list\.files.*pattern.*recursive=TRUE/ },
  { bash: 'ln -s target link', expect: /file\.symlink/ },
  { bash: 'basename /home/user/file.txt', expect: /basename/ },
  { bash: 'dirname /home/user/file.txt', expect: /dirname/ },
  { bash: 'realpath file.txt', expect: /normalizePath/ },
  { bash: 'mktemp', expect: /tempfile/ },
  { bash: 'stat file.txt', expect: /file\.info/ },
  { bash: 'du -sh dir/', expect: /file\.size/ },

  // Text processing
  { bash: 'grep "error" log.txt', expect: /grep\("error".*readLines\("log\.txt"\).*value=TRUE/ },
  { bash: 'grep -i "ERROR" log.txt', expect: /ignore\.case=TRUE/ },
  { bash: 'grep -v "debug" log.txt', expect: /invert=TRUE/ },
  { bash: 'grep -c "warn" log.txt', expect: /length\(grep/ },
  { bash: 'sed \'s/old/new/g\' file.txt', expect: /gsub\("old", "new"/ },
  { bash: 'sed \'s/old/new/\' file.txt', expect: /sub\("old", "new"/ },
  { bash: "awk '{print $2}' data.txt", expect: /strsplit.*function\(x\) x\[2\]/ },
  { bash: 'cut -d, -f2', expect: /strsplit.*",".*function\(x\) x\[2\]/ },
  { bash: 'sort file.txt', expect: /sort\(readLines\("file\.txt"\)\)/ },
  { bash: 'sort -rn file.txt', expect: /decreasing=TRUE/ },
  { bash: 'sort -u file.txt', expect: /unique/ },
  { bash: 'uniq -c', expect: /rle.*formatC/ },
  { bash: 'wc -l file.txt', expect: /length\(readLines\("file\.txt"\)\)/ },
  { bash: 'head -n 5 file.txt', expect: /readLines\("file\.txt", n=5\)/ },
  { bash: 'tail -n 5 file.txt', expect: /tail\(readLines\("file\.txt"\), 5\)/ },
  { bash: 'printf "%s=%d" name 42', expect: /sprintf\("%s=%d", "name", 42\)/ },
  { bash: 'tr "a-z" "A-Z"', expect: /toupper/ },
  { bash: 'tr -d "\\n"', expect: /gsub/ },

  // Pipes — data flows correctly through pipe chain
  { bash: 'cat data.csv | grep "error"', expect: /grep\("error",.*readLines\("data\.csv"\)/ },
  { bash: 'cat data.csv | grep "error" | sort | uniq', expect: /rle.*sort.*grep\("error",.*readLines/ },
  { bash: 'cat file.txt | sed \'s/old/new/g\' | sort -u', expect: /unique.*sort.*gsub\("old", "new",.*readLines/ },
  { bash: 'ls | head -n 5', expect: /head.*list\.files/ },
  { bash: 'echo "hello" | tr "a-z" "A-Z"', expect: /toupper.*"hello"/ },

  // Redirections
  { bash: 'echo "hello" > output.txt', expect: /writeLines.*capture\.output.*"output\.txt"/ },
  { bash: 'cat input.txt > output.txt', expect: /writeLines.*capture\.output.*readLines\("input\.txt"\)/ },

  // Variables
  { bash: 'x=5', expect: /x <- "5"/ },
  { bash: 'name="Sean"', expect: /name <- "Sean"/ },
  { bash: 'echo "Hello $name"', expect: /paste0\("Hello ", name\)/ },

  // Control flow
  { bash: 'if [ -f file.txt ]; then echo "exists"; fi', expect: /if \(file\.exists\("file\.txt"\)/ },
  { bash: 'for i in 1 2 3; do echo $i; done', expect: /for \(i in c\("1", "2", "3"\)\)/ },
  { bash: 'for f in *.csv; do echo $f; done', expect: /Sys\.glob\("\*\.csv"\)/ },
  { bash: 'while true; do echo loop; done', expect: /while/ },

  // Data
  { bash: 'jq ".name" data.json', expect: /jsonlite::fromJSON.*readLines\("data\.json"\).*\["name"\]/ },
  { bash: 'jq -r ".name"', expect: /as\.character/ },
  { bash: 'expr 1 + 2', expect: /cat\(1 \+ 2/ },

  // Network
  { bash: 'curl -s https://example.com', expect: /readLines\(url\("https:\/\/example\.com"\)\)/ },
  { bash: 'wget -O out.html https://example.com', expect: /download\.file/ },

  // System
  { bash: 'cd /tmp', expect: /setwd\("\/tmp"\)/ },
  { bash: 'pwd', expect: /getwd/ },
  { bash: 'date', expect: /Sys\.time/ },
  { bash: 'sleep 5', expect: /Sys\.sleep\(5\)/ },
  { bash: 'env', expect: /Sys\.getenv/ },
  { bash: 'export FOO=bar', expect: /Sys\.setenv\(FOO="bar"\)/ },
  { bash: 'which ls', expect: /Sys\.which/ },
  { bash: 'whoami', expect: /Sys\.getenv\("USER"\)/ },
  { bash: 'uname -a', expect: /Sys\.info/ },
  { bash: 'hostname', expect: /Sys\.info.*nodename/ },
  { bash: 'seq 10', expect: /seq_len\(10\)/ },
  { bash: 'exit 0', expect: /quit/ },
  { bash: 'exit 1', expect: /stop/ },
  { bash: 'source script.sh', expect: /source/ },

  // Unsupported
  { bash: 'ssh user@host', expect: /not available/ },
  { bash: 'sudo rm -rf /', expect: /not available/ },
  { bash: 'kill -9 1234', expect: /not available/ },

  // Functions
  { bash: 'greet() { echo "hello"; }', expect: /greet <- function/ },

  // Case
  { bash: 'case $x in\nfoo) echo "foo";;\nbar) echo "bar";;\nesac', expect: /switch/ },

  // Complex pipe chains — data flows right-to-left through nesting
  { bash: 'cat log.txt | grep ERROR | sort | uniq -c | sort -rn | head -n 10', expect: /head.*sort.*rle.*sort.*grep\("ERROR".*readLines/ },
]

// ── Run tests ────────────────────────────────────────────
console.log('╔══════════════════════════════════════════════════════════╗')
console.log('║         bash2r Test Suite — Bash → R Translator         ║')
console.log('╚══════════════════════════════════════════════════════════╝\n')

let passed = 0, failed = 0, errors = 0

for (const t of tests) {
  try {
    const r = bash2r(t.bash)
    const match = t.expect.test(r)
    if (match) {
      passed++
      console.log(`  ✓ ${t.bash}`)
    } else {
      failed++
      console.log(`  ✗ ${t.bash}`)
      console.log(`    Expected: ${t.expect}`)
      console.log(`    Got:      ${r.replace(/\n/g, '\\n').slice(0, 120)}`)
    }
  } catch (e) {
    errors++
    console.log(`  ✗ ${t.bash}`)
    console.log(`    ERROR: ${e.message}`)
  }
}

console.log(`\n  ──────────────────────────────────────`)
console.log(`  Results: ${passed} passed, ${failed} failed, ${errors} errors`)
console.log(`  Total:   ${tests.length} tests`)
console.log(`  Coverage: ${Object.keys(COMMANDS).length} commands registered`)
console.log()

if (failed > 0 || errors > 0) {
  console.log('  Failed/Error details shown above.\n')
}

// Also show a few example translations
console.log('  ── Example Translations ──────────────────────────')
const examples = [
  'echo "Hello World"',
  'cat data.csv | grep "error" | sort | uniq -c | sort -rn | head -n 5',
  'if [ -f config.json ]; then jq -r ".name" config.json; fi',
  'for f in *.csv; do wc -l "$f"; done',
  'find . -name "*.js" -type f',
  'curl -s https://api.example.com | jq ".results"',
  'export PATH=$PATH:/usr/local/bin',
  'mkdir -p build/dist && cp -r src/* build/dist/',
  'ls -la | awk \'{print $5, $9}\' | sort -rn | head -n 10',
  'date +"%Y-%m-%d %H:%M:%S"',
]

for (const ex of examples) {
  console.log(`\n  bash$ ${ex}`)
  try {
    console.log(`     R> ${bash2r(ex).replace(/\n/g, '\n     R> ')}`)
  } catch (e) {
    console.log(`     R> ERROR: ${e.message}`)
  }
}
console.log()
