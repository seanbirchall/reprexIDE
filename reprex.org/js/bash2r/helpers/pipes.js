// pipes.js — Pipe translation with sentinel-based approach

// Sentinel used to mark where piped input goes in translated R code.
// Each command translator uses this when it reads from stdin/pipe.
export const PIPE_SENTINEL = '__PIPE_IN__'

/**
 * Check if an R code string contains the pipe sentinel.
 */
export function usesPipeInput(rCode) {
  return rCode.includes(PIPE_SENTINEL)
}

/**
 * Extract the data expression from a cat() wrapped R expression.
 * e.g. 'cat(readLines("file"), sep="\\n")' → 'readLines("file")'
 * e.g. 'cat(grep("x", readLines("f"), value=TRUE), sep="\\n")' → 'grep("x", readLines("f"), value=TRUE)'
 * Non-cat expressions are returned as-is.
 */
export function extractDataExpr(rCode) {
  // Match cat(..., sep="\\n") pattern — extract the first argument
  const m = rCode.match(/^cat\((.*),\s*sep="\\n"\)$/)
  if (m) return m[1]
  // Match cat(..., "\\n") — legacy echo pattern
  const m2 = rCode.match(/^cat\((.*),\s*"\\n"\)$/)
  if (m2) return m2[1]
  // Match cat(..., "\\n", sep="") — echo/single-value pattern
  const m3 = rCode.match(/^cat\((.*),\s*"\\n",\s*sep=""\)$/)
  if (m3) return m3[1]
  return rCode
}

/**
 * Chain two R expressions with a pipe.
 * If the right side uses PIPE_SENTINEL, substitute it.
 * Otherwise, wrap in a lambda.
 * Strips cat() wrapper from left side so raw data flows through.
 */
export function chainPipe(leftR, rightR) {
  const leftData = extractDataExpr(leftR)

  if (usesPipeInput(rightR)) {
    return rightR.replace(new RegExp(PIPE_SENTINEL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), `(${leftData})`)
  }
  // Right side doesn't explicitly consume pipe — wrap in lambda
  return `${leftData} |>\n  (\\(.) ${rightR})()`
}
