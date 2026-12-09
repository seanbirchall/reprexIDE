// arithmetic.js — Bash arithmetic → R arithmetic
// Handles $(( )), (( )), let, expr

import { getNodeType } from '../parser.js'

/**
 * Translate an ArithmExp AST node to R.
 */
export function arithmExpToR(node) {
  if (!node || !node.X) return '0'
  return arithmNodeToR(node.X)
}

/**
 * Translate arithmetic expression node to R.
 */
export function arithmNodeToR(node) {
  if (!node) return '0'
  const type = getNodeType(node)

  switch (type) {
    case 'BinaryArithm': {
      const left = arithmNodeToR(node.X)
      const right = arithmNodeToR(node.Y)
      const op = arithmOpToR(node.Op)
      if (op === '**') return `${left}^${right}`
      return `(${left} ${op} ${right})`
    }
    case 'UnaryArithm': {
      const operand = arithmNodeToR(node.X)
      const op = node.Op
      // Post/pre increment/decrement
      // Op values: ++ is 0x3f, -- is 0x40
      if (op === 0x3f) return `${operand} + 1` // ++
      if (op === 0x40) return `${operand} - 1` // --
      // Negation
      if (op === 0x2d) return `-(${operand})` // -
      if (op === 0x21) return `!(${operand})` // !
      return operand
    }
    case 'ParenArithm':
      return `(${arithmNodeToR(node.X)})`
    case 'Word':
      // Could be a number or variable name
      if (node.Parts && node.Parts.length === 1) {
        const part = node.Parts[0]
        const pt = getNodeType(part)
        if (pt === 'Lit') {
          const val = part.Value
          if (/^\d+$/.test(val)) return val
          return val // variable name
        }
        if (pt === 'ParamExp') return part.Param.Value
      }
      return '0'
    default:
      return '0'
  }
}

function arithmOpToR(op) {
  // mvdan-sh arithmetic operator tokens
  const ops = {
    0x15: '+',   // Add
    0x18: '-',   // Sub
    0x14: '*',   // Mul
    0x1a: '/',   // Quo (integer div)
    0x1b: '%%',  // Rem (modulo)
    0x2c: '**',  // Pow
    0x26: '==',  // Eql
    0x27: '!=',  // Neq
    0x2e: '<',   // Lss
    0x2f: '>',   // Gtr
    0x30: '<=',  // Leq
    0x31: '>=',  // Geq
    0x1c: '&',   // And (bitwise)
    0x1d: '|',   // Or (bitwise)
    0x1f: '^',   // Xor (bitwise)
    0x20: '<<',  // Shl
    0x21: '>>',  // Shr
    0x22: '&&',  // AndAnd
    0x23: '||',  // OrOr
    0x32: '+=',
    0x33: '-=',
    0x34: '*=',
    0x35: '/=',
    0x36: '%=',
    0x3d: '=',   // Assign
  }
  return ops[op] || '+'
}

/**
 * Translate a bash `let` command's arguments to R.
 * let "x=5" → x <- 5
 * let "x++" → x <- x + 1
 */
export function translateLet(exprStr) {
  if (exprStr.includes('=') && !exprStr.includes('==')) {
    const [name, ...rest] = exprStr.split('=')
    const value = rest.join('=')
    return `${name.trim()} <- ${value.trim() || '0'}`
  }
  if (exprStr.includes('++')) {
    const name = exprStr.replace('++', '').trim()
    return `${name} <- ${name} + 1`
  }
  if (exprStr.includes('--')) {
    const name = exprStr.replace('--', '').trim()
    return `${name} <- ${name} - 1`
  }
  return `stop("bash: let: unsupported expression")`
}
