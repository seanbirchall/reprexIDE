// quoting.js — String conversion and R string escaping utilities

import { getNodeType } from '../parser.js'

/**
 * Convert a Word AST node to a plain string (for flag parsing, filenames, etc.)
 */
export function wordToString(word) {
  if (!word || !word.Parts) return ''
  return word.Parts.map(partToString).join('')
}

function partToString(part) {
  const type = getNodeType(part)
  switch (type) {
    case 'Lit':
      return part.Value
    case 'SglQuoted':
      return part.Value
    case 'DblQuoted':
      return part.Parts ? part.Parts.map(partToString).join('') : ''
    case 'ParamExp':
      return `\${${part.Param.Value}}`
    case 'CmdSubst':
      return `$(...)` // placeholder
    default:
      return ''
  }
}

/**
 * Convert a Word AST node to an R expression.
 * Simple literals stay as R strings, variables become R identifiers,
 * interpolation becomes paste0().
 */
export function wordToR(word) {
  if (!word || !word.Parts) return '""'
  if (word.Parts.length === 1) return partToR(word.Parts[0])

  // Multiple parts = string interpolation → paste0()
  const segments = word.Parts.map(part => {
    const type = getNodeType(part)
    if (type === 'Lit') return `"${escapeR(part.Value)}"`
    if (type === 'SglQuoted') return `"${escapeR(part.Value)}"`
    if (type === 'ParamExp') return paramExpToR(part)
    if (type === 'DblQuoted') return dblQuotedToR(part)
    if (type === 'CmdSubst') return cmdSubstToR(part)
    return partToR(part)
  })
  return `paste0(${segments.join(', ')})`
}

/**
 * Convert a single Part AST node to an R expression.
 */
export function partToR(part) {
  const type = getNodeType(part)
  switch (type) {
    case 'Lit':
      return `"${escapeR(part.Value)}"`
    case 'SglQuoted':
      return `"${escapeR(part.Value)}"`
    case 'DblQuoted':
      return dblQuotedToR(part)
    case 'ParamExp':
      return paramExpToR(part)
    case 'CmdSubst':
      return cmdSubstToR(part)
    case 'ArithmExp':
      return arithmExpToR(part)
    default:
      return `"${type}"`
  }
}

function dblQuotedToR(part) {
  if (!part.Parts) return '""'
  const hasExpansion = part.Parts.some(p => getNodeType(p) !== 'Lit')
  if (!hasExpansion) {
    return `"${part.Parts.map(p => escapeR(p.Value)).join('')}"`
  }
  const segments = part.Parts.map(p => {
    const pt = getNodeType(p)
    if (pt === 'Lit') return `"${escapeR(p.Value)}"`
    if (pt === 'ParamExp') return paramExpToR(p)
    if (pt === 'CmdSubst') return cmdSubstToR(p)
    return partToR(p)
  })
  return `paste0(${segments.join(', ')})`
}

/**
 * Translate parameter expansions to R.
 * Handles: $var, ${var}, ${var:-default}, ${#var}, ${var/old/new}, etc.
 */
function paramExpToR(part) {
  const varName = part.Param.Value

  // Simple variable: $var or ${var}
  if (!part.Exp && !part.Slice && !part.Repl && !part.Length) {
    return varName
  }

  // ${#var} — string length
  if (part.Length) {
    return `nchar(${varName})`
  }

  // ${var/old/new} or ${var//old/new} — substitution
  if (part.Repl) {
    const orig = part.Repl.Orig ? wordToString(part.Repl.Orig) : ''
    const with_ = part.Repl.With ? wordToString(part.Repl.With) : ''
    const fn = part.Repl.All ? 'gsub' : 'sub'
    return `${fn}("${escapeR(orig)}", "${escapeR(with_)}", ${varName})`
  }

  // ${var:offset:length} — substring
  if (part.Slice) {
    const offset = part.Slice.Offset ? wordToString(part.Slice.Offset) : '0'
    const length = part.Slice.Length ? wordToString(part.Slice.Length) : null
    if (length) {
      return `substr(${varName}, ${offset} + 1, ${offset} + ${length})`
    }
    return `substring(${varName}, ${offset} + 1)`
  }

  // ${var:-default}, ${var:=default}, ${var#pattern}, ${var%pattern}
  if (part.Exp) {
    const op = part.Exp.Op
    const word = part.Exp.Word ? wordToR(part.Exp.Word) : '""'

    // Op is a numeric token — we need to check the string representation
    // Common ops from mvdan-sh:
    // These are token constants, so we match on the numeric value
    // For safety, try to detect from the Exp fields
    switch (op) {
      case 0x3a: // ${var:-default} or ${var:=default}
      case 0x57: // ColMinus :-
        return `ifelse(nchar(${varName}) == 0, ${word}, ${varName})`
      case 0x58: // ColAssign :=
        return `{ if (nchar(${varName}) == 0) ${varName} <- ${word}; ${varName} }`
      case 0x59: // ColPlus :+
        return `ifelse(nchar(${varName}) > 0, ${word}, "")`
      case 0x54: // Hash # (prefix strip)
        return `sub(paste0("^", ${word}), "", ${varName})`
      case 0x56: // Percent % (suffix strip)
        return `sub(paste0(${word}, "$"), "", ${varName})`
      case 0x55: // DblHash ## (greedy prefix)
        return `sub(paste0("^.*", ${word}), "", ${varName})`
      default:
        // Fallback: just return the variable
        return varName
    }
  }

  return varName
}

function cmdSubstToR(part) {
  // Import would be circular, so we use a global reference
  // This gets set by translate.js
  if (typeof globalThis.__bash2r_stmtsToR === 'function') {
    return globalThis.__bash2r_stmtsToR(part.Stmts)
  }
  return 'stop("bash: command substitution not available in this environment")'
}

function arithmExpToR(part) {
  // Arithmetic expressions: $(( x + 1 ))
  if (typeof globalThis.__bash2r_arithmToR === 'function') {
    return globalThis.__bash2r_arithmToR(part)
  }
  return 'stop("bash: arithmetic expansion not available in this environment")'
}

/**
 * Escape a string for use inside R double-quoted strings.
 */
export function escapeR(str) {
  return str
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
}
