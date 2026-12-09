// translate.js — Core AST walker and translation engine
// Walks the mvdan-sh AST and produces R code

import { getNodeType } from './parser.js'
import { wordToString, wordToR, partToR, escapeR } from './helpers/quoting.js'
import { COMMANDS } from './commands/index.js'
import { chainPipe, PIPE_SENTINEL } from './helpers/pipes.js'
import { arithmExpToR, arithmNodeToR, translateLet } from './helpers/arithmetic.js'

// Wire up circular dependency for command substitution in quoting.js
globalThis.__bash2r_stmtsToR = stmtsToR
globalThis.__bash2r_arithmToR = arithmExpToR

// ── Test command translation ─────────────────────────────

function translateTestCommand(args) {
  const strs = args.map(wordToString).filter(s => s !== ']')

  if (strs.length === 1) {
    // [ str ] — true if string is non-empty
    const operand = resolveTestOperand(strs[0])
    return `nchar(${operand}) > 0`
  }

  if (strs.length === 2) {
    const op = strs[0]
    const operand = resolveTestOperand(strs[1])
    switch (op) {
      case '-f': return `file.exists(${operand}) && !file.info(${operand})$isdir`
      case '-d': return `dir.exists(${operand})`
      case '-e': return `file.exists(${operand})`
      case '-r': return `file.access(${operand}, 4) == 0`
      case '-w': return `file.access(${operand}, 2) == 0`
      case '-x': return `file.access(${operand}, 1) == 0`
      case '-s': return `file.exists(${operand}) && file.size(${operand}) > 0`
      case '-z': return `nchar(${operand}) == 0`
      case '-n': return `nchar(${operand}) > 0`
      case '!': return `!(${operand})`
      case '-L': case '-h': return `Sys.readlink(${operand}) != ""`
      default: return `{ cat("bash: test: unsupported operator ${escapeR(op)}\\n", file=stderr()); FALSE }`
    }
  }

  if (strs.length === 3) {
    const left = resolveTestOperand(strs[0])
    const op = strs[1]
    const right = resolveTestOperand(strs[2])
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

  // Complex expressions with -a (and) and -o (or)
  if (strs.includes('-a')) {
    const idx = strs.indexOf('-a')
    const left = translateTestCommand(strs.slice(0, idx).map(s => ({ Parts: [{ Value: s }] })))
    const right = translateTestCommand(strs.slice(idx + 1).map(s => ({ Parts: [{ Value: s }] })))
    return `(${left}) && (${right})`
  }
  if (strs.includes('-o')) {
    const idx = strs.indexOf('-o')
    const left = translateTestCommand(strs.slice(0, idx).map(s => ({ Parts: [{ Value: s }] })))
    const right = translateTestCommand(strs.slice(idx + 1).map(s => ({ Parts: [{ Value: s }] })))
    return `(${left}) || (${right})`
  }

  return '{ cat("bash: test: expression too complex for this environment\\n", file=stderr()); FALSE }'
}

function resolveTestOperand(s) {
  if (s.startsWith('${') && s.endsWith('}')) return s.slice(2, -1)
  if (s.startsWith('$')) return s.slice(1)
  if (/^\d+$/.test(s)) return s
  return `"${escapeR(s)}"`
}

// ── AST translation ──────────────────────────────────────

function translateCallExpr(node) {
  const assigns = []
  if (node.Assigns && node.Assigns.length > 0) {
    for (const a of node.Assigns) {
      const name = a.Name.Value
      const val = a.Value ? wordToR(a.Value) : '""'
      assigns.push(`${name} <- ${val}`)
    }
  }

  if (!node.Args || node.Args.length === 0) {
    return assigns.join('\n')
  }

  const cmdName = wordToString(node.Args[0])
  const args = node.Args.slice(1)

  // Handle [ ] test command
  if (cmdName === '[' || cmdName === 'test') {
    return translateTestCommand(args)
  }

  // Handle let
  if (cmdName === 'let') {
    const exprs = args.map(wordToString)
    return exprs.map(e => translateLet(e)).join('\n')
  }

  let result
  if (COMMANDS[cmdName]) {
    result = COMMANDS[cmdName](args)
  } else {
    // Unknown command — no system2(), just error
    const rArgs = args.map(a => wordToString(a)).join(' ')
    result = `stop("bash: ${escapeR(cmdName)}: command not available in this environment")`
  }

  if (assigns.length > 0) {
    return assigns.join('\n') + '\n' + result
  }
  return result
}

function translateBinaryCmd(node) {
  const opNum = node.Op

  // Pipe: 0xc
  if (opNum === 0xc) {
    const leftR = translateStmt(node.X)
    const yCmd = node.Y.Cmd
    const rightR = yCmd ? translateCmd(yCmd) : ''

    let result = chainPipe(leftR, rightR)

    // Apply redirects from the Y statement
    if (node.Y.Redirs && node.Y.Redirs.length > 0) {
      for (const redir of node.Y.Redirs) {
        const target = redir.Word ? wordToString(redir.Word) : ''
        if (target) {
          result = `writeLines(${result}, "${escapeR(target)}")`
        }
      }
    }

    return result
  }

  const xR = translateStmt(node.X)
  const yR = translateStmt(node.Y)

  // && (AndAnd: 0xa)
  if (opNum === 0xa) {
    return `if (tryCatch({ ${xR}; TRUE }, error=function(e) FALSE)) {\n  ${yR}\n}`
  }

  // || (OrOr: 0xb)
  if (opNum === 0xb) {
    return `tryCatch(${xR}, error=function(e) ${yR})`
  }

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
    case 'DeclClause': return translateDeclClause(cmd)
    case 'ArithmCmd': return translateArithmCmd(cmd)
    default: return `cat("bash: unsupported syntax: ${escapeR(type)}\\n", file=stderr())`
  }
}

function translateIfClause(node) {
  const cond = stmtsToR(node.Cond)
  const then = stmtsToR(node.Then)
  let r = `if (${cond}) {\n  ${then}\n}`

  if (node.Else) {
    const elseType = getNodeType(node.Else)
    if (elseType === 'IfClause' && node.Else.Cond && node.Else.Cond.length > 0) {
      // elif → else if
      const elseR = translateIfClause(node.Else)
      r += ` else ${elseR}`
    } else if (elseType === 'IfClause' && (!node.Else.Cond || node.Else.Cond.length === 0)) {
      // plain else — mvdan-sh stores else body in .Then of an IfClause with empty .Cond
      const elseR = stmtsToR(node.Else.Then)
      r += ` else {\n  ${elseR}\n}`
    } else {
      const elseR = stmtsToR(node.Else)
      r += ` else {\n  ${elseR}\n}`
    }
  }
  return r
}

function translateForClause(node) {
  const loop = node.Loop
  const loopType = getNodeType(loop)

  if (loopType === 'WordIter') {
    const varName = loop.Name ? loop.Name.Value : 'i'
    const items = loop.Items ? loop.Items.map(w => {
      const s = wordToString(w)
      if (s.includes('*') || s.includes('?')) return `Sys.glob("${escapeR(s)}")`
      return wordToR(w)
    }) : []

    const hasGlob = loop.Items?.some(w => {
      const s = wordToString(w)
      return s.includes('*') || s.includes('?')
    })

    let iterExpr
    if (items.length === 1 && hasGlob) {
      iterExpr = items[0]
    } else if (items.length > 0) {
      iterExpr = `c(${items.join(', ')})`
    } else {
      iterExpr = 'list()'
    }

    const body = stmtsToR(node.Do)
    return `for (${varName} in ${iterExpr}) {\n  ${body}\n}`
  }

  if (loopType === 'CStyleLoop') {
    // C-style: for ((init; cond; step))
    const init = loop.Init ? arithmNodeToR(loop.Init) : ''
    const cond = loop.Cond ? arithmNodeToR(loop.Cond) : 'TRUE'
    const step = loop.Post ? arithmNodeToR(loop.Post) : ''
    const body = stmtsToR(node.Do)

    // Try to detect simple patterns: for ((i=0; i<N; i++))
    if (init && cond && step) {
      return `{ ${init}\n  while (${cond}) {\n    ${body}\n    ${step}\n  }\n}`
    }
    return `while (${cond}) {\n  ${body}\n}`
  }

  return `cat("bash: unsupported for loop type\\n", file=stderr())`
}

function translateWhileClause(node) {
  // Check for while-read pattern in piped context (no file redirect available)
  const whileRead = detectWhileRead(node, [])
  if (whileRead) return whileRead

  const cond = stmtsToR(node.Cond)
  const body = stmtsToR(node.Do)
  // Handle `until` (node.Until flag)
  if (node.Until) {
    return `while (!(${cond})) {\n  ${body}\n}`
  }
  return `while (${cond}) {\n  ${body}\n}`
}

function translateCaseClause(node) {
  const word = wordToR(node.Word)
  let r = `switch(${word},\n`
  if (node.Items) {
    for (const item of node.Items) {
      const patterns = item.Patterns ? item.Patterns.map(wordToString) : []
      const body = stmtsToR(item.Stmts)
      for (const pat of patterns) {
        if (pat === '*') {
          r += `  ${body}\n`  // default case
        } else {
          r += `  "${escapeR(pat)}" = ${body},\n`
        }
      }
    }
  }
  r += ')'
  return r
}

function translateTestClause(node) {
  // [[ ... ]]
  return translateTestExpr(node.X)
}

function translateTestExpr(node) {
  const type = getNodeType(node)
  switch (type) {
    case 'BinaryTest': {
      const x = translateTestExpr(node.X)
      const y = translateTestExpr(node.Y)
      const opStr = binaryTestOpToR(node.Op)
      if (opStr === '=~') {
        return `grepl(${y}, ${x})`
      }
      return `${x} ${opStr} ${y}`
    }
    case 'UnaryTest': {
      const x = translateTestExpr(node.X)
      const opStr = unaryTestOpToR(node.Op)
      return `${opStr}(${x})`
    }
    case 'ParenTest':
      return `(${translateTestExpr(node.X)})`
    case 'Word':
      return wordToR(node)
    default:
      return `{ cat("bash: [[ ]]: unsupported test expression\\n", file=stderr()); FALSE }`
  }
}

function binaryTestOpToR(op) {
  // mvdan-sh binary test operators
  const ops = {
    0x36: '==',  // TsMatch (==)
    0x37: '!=',  // TsNot (!=)
    0x38: '=~',  // TsReMatch (=~)
    0x31: '==',  // Eql
    0x32: '!=',  // Neq
    0x3d: '<',   // TsBefore
    0x3e: '>',   // TsAfter
  }
  return ops[op] || '=='
}

function unaryTestOpToR(op) {
  // mvdan-sh unary test operators
  const ops = {
    0x2b: 'file.exists',     // TsExists -e
    0x2c: 'file.exists',     // TsRegFile -f (close enough)
    0x2d: 'dir.exists',      // TsDirect -d
    0x30: 'Sys.readlink',    // TsSymLink -L
    0x33: '!',               // TsNot !
    0x39: (x) => `nchar(${x}) == 0`, // TsEmpty -z
    0x3a: (x) => `nchar(${x}) > 0`,  // TsNEmpty -n
  }
  const r = ops[op]
  if (typeof r === 'function') return r
  return r || 'file.exists'
}

function translateFuncDecl(node) {
  const name = node.Name.Value
  const body = translateStmt(node.Body)
  return `${name} <- function() {\n  ${body}\n}`
}

function translateDeclClause(cmd) {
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

function translateArithmCmd(cmd) {
  // (( expr ))
  if (cmd.X) {
    const type = getNodeType(cmd.X)
    if (type === 'BinaryArithm' && cmd.X.Op === 0x3d) {
      // Assignment: (( x = 5 ))
      const name = arithmNodeToR(cmd.X.X)
      const val = arithmNodeToR(cmd.X.Y)
      return `${name} <- ${val}`
    }
    // Post-increment: (( x++ ))
    if (type === 'UnaryArithm') {
      const operand = arithmNodeToR(cmd.X.X)
      if (cmd.X.Op === 0x3f) return `${operand} <- ${operand} + 1`
      if (cmd.X.Op === 0x40) return `${operand} <- ${operand} - 1`
    }
    return arithmNodeToR(cmd.X)
  }
  return `cat("bash: arithmetic expression not supported\\n", file=stderr())`
}

// ── Statement translation ────────────────────────────────

export function translateStmt(stmt) {
  if (!stmt) return ''
  const cmd = stmt.Cmd
  if (!cmd) return ''

  const redirs = stmt.Redirs || []

  // ── Detect while-read pattern ──
  // while read var; do ...; done < file  →  for (var in readLines("file")) { ... }
  if (getNodeType(cmd) === 'WhileClause') {
    const whileRead = detectWhileRead(cmd, redirs)
    if (whileRead) return whileRead
  }

  // ── Detect heredoc redirects ──
  const heredocRedir = redirs.find(r => r.Op === 0x3d || r.Op === 0x3e) // << or <<-
  if (heredocRedir && heredocRedir.Hdoc) {
    return translateHeredoc(cmd, heredocRedir, redirs)
  }

  let r = translateCmd(cmd)

  // Handle regular redirections
  // Op codes: > is 0x36, >> is 0x37, < is 0x38
  if (redirs.length > 0) {
    for (const redir of redirs) {
      const target = redir.Word ? wordToString(redir.Word) : ''
      if (target && redir.Op === 0x36) {
        // > file (overwrite)
        r = `writeLines(capture.output(${r}), "${escapeR(target)}")`
      } else if (target && redir.Op === 0x37) {
        // >> file (append)
        r = `cat(capture.output(${r}), file="${escapeR(target)}", sep="\\n", append=TRUE)`
      } else if (target && redir.Op !== 0x38) {
        // Fallback for other write redirects (not < input)
        r = `writeLines(capture.output(${r}), "${escapeR(target)}")`
      }
    }
  }

  return r
}

// ── Heredoc translation ──────────────────────────────────

function translateHeredoc(cmd, heredocRedir, allRedirs) {
  // Convert heredoc content (Word node with Lit/ParamExp parts) to R
  const hdoc = heredocRedir.Hdoc
  const content = heredocToR(hdoc)

  // Check for additional > redirect (cat << EOF > file)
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

  // Plain heredoc → output to stdout
  return `cat(${content}, sep="\\n")`
}

function heredocToR(hdocWord) {
  if (!hdocWord || !hdocWord.Parts || hdocWord.Parts.length === 0) return 'character(0)'

  // Split content into lines, removing the trailing newline
  // Heredoc Lit parts contain embedded newlines as line separators
  const hasExpansion = hdocWord.Parts.some(p => getNodeType(p) !== 'Lit')

  if (!hasExpansion) {
    // Pure literal — split into lines
    const text = hdocWord.Parts.map(p => p.Value).join('')
    const lines = text.replace(/\n$/, '').split('\n')
    if (lines.length === 1) return `"${escapeR(lines[0])}"`
    return `c(${lines.map(l => `"${escapeR(l)}"`).join(', ')})`
  }

  // Has variable expansion — use wordToR for the whole thing, then strsplit
  // Build the content as a single paste0() expression, then split on newlines
  const rExpr = wordToR(hdocWord)
  return `strsplit(sub("\\n$", "", ${rExpr}), "\\n")[[1]]`
}

// ── While-read detection ─────────────────────────────────

function detectWhileRead(whileCmd, redirs) {
  // Pattern: while [IFS=...] read [-r] var; do ...; done [< file]
  if (!whileCmd.Cond || whileCmd.Cond.length !== 1) return null
  const condStmt = whileCmd.Cond[0]
  const condCmd = condStmt ? condStmt.Cmd : null
  if (!condCmd || getNodeType(condCmd) !== 'CallExpr') return null

  const args = condCmd.Args
  if (!args || args.length === 0) return null

  const cmdName = wordToString(args[0])
  if (cmdName !== 'read') return null

  // Extract variable name(s) from read args (skip flags like -r)
  const readArgs = args.slice(1).map(a => wordToString(a))
  const varNames = readArgs.filter(a => !a.startsWith('-'))
  const varName = varNames[0] || 'REPLY'

  // Find < redirect for input file
  const inputRedir = redirs.find(r => r.Op === 0x38) // < file
  const body = stmtsToR(whileCmd.Do)

  if (inputRedir) {
    const file = wordToString(inputRedir.Word)
    return `for (${varName} in readLines("${escapeR(file)}")) {\n  ${body}\n}`
  }

  // Piped while-read (no < redirect) — input comes from pipe
  return `for (${varName} in ${PIPE_SENTINEL}) {\n  ${body}\n}`
}

export function stmtsToR(stmts) {
  if (!stmts || stmts.length === 0) return ''
  return stmts.map(translateStmt).filter(Boolean).join('\n')
}
