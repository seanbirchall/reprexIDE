// index.js — bash2r entry point
// Translates bash commands to R code that produces bash-identical output.
// Used to intercept LLM bash tool calls and run them in webR.

import { parse, initParser } from './parser.js'
import { stmtsToR } from './translate.js'
import { buildFinalR } from './output/formatter.js'

/**
 * Translate bash code to R code.
 *
 * @param {string} bashCode - Bash command(s) to translate
 * @param {Object} options
 * @param {boolean} options.wrap - Wrap in tryCatch (default: true)
 * @returns {{ rCode: string, bashCode: string }}
 */
export function translate(bashCode, options = {}) {
  try {
    const file = parse(bashCode)
    const rawR = stmtsToR(file.Stmts)
    const rCode = buildFinalR(rawR, options)
    return { rCode, bashCode }
  } catch (e) {
    // Parse error — return an R expression that outputs the error
    return {
      rCode: `cat("bash: syntax error: ${e.message.replace(/"/g, '\\"').replace(/\n/g, ' ')}\\n", file=stderr())`,
      bashCode,
    }
  }
}

/**
 * Initialize the parser. Call once before using translate().
 * In browser: call after mvdan-sh <script> has loaded.
 * In Node.js: called automatically on first use.
 */
export { initParser }

// Re-export for direct access
export { stmtsToR } from './translate.js'
export { COMMANDS, isKnownCommand } from './commands/index.js'
