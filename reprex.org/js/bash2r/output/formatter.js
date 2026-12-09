// formatter.js — R output → bash-style output formatting
// Since each command translator already emits cat()-based R code that
// produces bash-identical output, this module handles edge cases:
// - tryCatch wrapping for error handling
// - Exit code simulation

/**
 * Wrap translated R code in tryCatch for clean error handling.
 */
export function wrapInTryCatch(rCode) {
  // Don't wrap if it's already a simple assignment or empty
  if (!rCode || rCode.startsWith('#')) return rCode
  if (/^[a-zA-Z_]\w*\s*<-/.test(rCode) && !rCode.includes('\n')) return rCode

  return `tryCatch({
${rCode}
}, error = function(e) {
  cat(paste0("bash: ", conditionMessage(e), "\\n"), file=stderr())
})`
}

/**
 * Build the final R code from a translation result.
 * Multi-statement bash scripts get each statement wrapped.
 */
export function buildFinalR(rCode, options = {}) {
  if (!rCode) return ''

  if (options.wrap !== false) {
    return wrapInTryCatch(rCode)
  }
  return rCode
}
