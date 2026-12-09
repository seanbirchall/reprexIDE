// data.js — Data processing command translators (jq, bc, expr)

import { wordToString, escapeR } from '../helpers/quoting.js'
import { PIPE_SENTINEL } from '../helpers/pipes.js'

export const dataCommands = {

  jq(args) {
    const strs = args.map(wordToString)
    let raw = false, filter = null
    const files = []

    for (let i = 0; i < strs.length; i++) {
      if (strs[i] === '-r' || strs[i] === '--raw-output') raw = true
      else if (strs[i] === '-e' || strs[i] === '--exit-status') { /* ignore */ }
      else if (strs[i] === '-c' || strs[i] === '--compact-output') { /* ignore */ }
      else if (strs[i] === '-S' || strs[i] === '--sort-keys') { /* ignore */ }
      else if (strs[i] === '-n' || strs[i] === '--null-input') { /* ignore */ }
      else if (!strs[i].startsWith('-') && filter === null) filter = strs[i]
      else if (!strs[i].startsWith('-')) files.push(strs[i])
    }

    if (!filter || filter === '.') {
      const input = files.length > 0
        ? `readLines("${escapeR(files[0])}")`
        : PIPE_SENTINEL
      if (raw) {
        return `cat(jsonlite::toJSON(jsonlite::fromJSON(paste(${input}, collapse="\\n")), auto_unbox=TRUE, pretty=TRUE), "\\n", sep="")`
      }
      return `cat(jsonlite::toJSON(jsonlite::fromJSON(paste(${input}, collapse="\\n")), auto_unbox=TRUE, pretty=TRUE), "\\n", sep="")`
    }

    const input = files.length > 0
      ? `paste(readLines("${escapeR(files[0])}"), collapse="\\n")`
      : `paste(${PIPE_SENTINEL}, collapse="\\n")`

    const rExpr = jqFilterToR(filter, `jsonlite::fromJSON(${input})`, raw)
    return rExpr
  },

  bc(args) {
    const strs = args.map(wordToString)
    // bc typically reads from stdin
    const input = PIPE_SENTINEL
    return `cat(eval(parse(text=gsub("\\\\^", "**", ${input}))), "\\n", sep="")`
  },

  expr(args) {
    const strs = args.map(wordToString)
    // expr takes space-separated arithmetic: expr 1 + 2
    const tokens = []
    for (const s of strs) {
      if (s === '+' || s === '-' || s === '/' || s === '%') tokens.push(s)
      else if (s === '*') tokens.push('*') // bash expr uses \* for multiply
      else if (s === '=') tokens.push('==')
      else if (s === '!=') tokens.push('!=')
      else if (s === '<') tokens.push('<')
      else if (s === '>') tokens.push('>')
      else if (s === '<=') tokens.push('<=')
      else if (s === '>=') tokens.push('>=')
      else if (s === '&') tokens.push('&&')
      else if (s === '|') tokens.push('||')
      else if (s === 'length') {
        // expr length "string" → nchar
        const str = strs[strs.indexOf(s) + 1]
        return `cat(nchar("${escapeR(str || '')}"), "\\n", sep="")`
      }
      else if (s === 'substr') {
        // expr substr STRING POS LENGTH
        const idx = strs.indexOf(s)
        const str = strs[idx + 1] || ''
        const pos = strs[idx + 2] || '1'
        const len = strs[idx + 3] || '1'
        return `cat(substr("${escapeR(str)}", ${pos}, ${parseInt(pos) + parseInt(len) - 1}), "\\n", sep="")`
      }
      else if (s === 'match') {
        const idx = strs.indexOf(s)
        const str = strs[idx + 1] || ''
        const pat = strs[idx + 2] || ''
        return `cat(regexpr("${escapeR(pat)}", "${escapeR(str)}"), "\\n", sep="")`
      }
      else tokens.push(s)
    }
    return `cat(${tokens.join(' ')}, "\\n", sep="")`
  },
}

/**
 * Translate a jq filter expression to R.
 * Supports common patterns LLMs generate.
 */
function jqFilterToR(filter, inputExpr, raw) {
  // Remove leading/trailing whitespace
  filter = filter.trim()

  // Identity: .
  if (filter === '.') {
    return formatJqOutput(inputExpr, raw)
  }

  // Pipe: .foo | .bar
  if (filter.includes(' | ')) {
    const parts = filter.split(' | ')
    let expr = inputExpr
    for (const part of parts) {
      expr = jqSingleFilterToR(part.trim(), expr, raw)
    }
    return formatJqOutput(expr, raw)
  }

  const expr = jqSingleFilterToR(filter, inputExpr, raw)
  return formatJqOutput(expr, raw)
}

function jqSingleFilterToR(filter, inputExpr, raw) {
  // .key or .key.subkey — property access
  if (/^\.[a-zA-Z_][\w.]*$/.test(filter)) {
    const keys = filter.slice(1).split('.')
    let expr = inputExpr
    for (const key of keys) {
      expr = `${expr}[["${key}"]]`
    }
    return expr
  }

  // .[] — array iteration
  if (filter === '.[]') {
    return `unlist(${inputExpr})`
  }

  // .[N] — array index
  const indexMatch = filter.match(/^\.\[(\d+)\]$/)
  if (indexMatch) {
    return `${inputExpr}[[${parseInt(indexMatch[1]) + 1}]]`
  }

  // .key[] — access then iterate
  const keyIterMatch = filter.match(/^\.([a-zA-Z_]\w*)\[\]$/)
  if (keyIterMatch) {
    return `unlist(${inputExpr}[["${keyIterMatch[1]}"]])`
  }

  // keys
  if (filter === 'keys') {
    return `names(${inputExpr})`
  }

  // values
  if (filter === 'values') {
    return `unname(unlist(${inputExpr}))`
  }

  // length
  if (filter === 'length') {
    return `length(${inputExpr})`
  }

  // type
  if (filter === 'type') {
    return `class(${inputExpr})`
  }

  // select(.key > N)
  const selectMatch = filter.match(/^select\((.+)\)$/)
  if (selectMatch) {
    const cond = selectMatch[1]
    // Translate jq condition to R
    const rCond = cond
      .replace(/\.([a-zA-Z_]\w*)/g, 'x[["$1"]]')
      .replace(/==/g, '==')
      .replace(/!=/g, '!=')
    return `Filter(function(x) ${rCond}, ${inputExpr})`
  }

  // map(.key) or map(expr)
  const mapMatch = filter.match(/^map\((.+)\)$/)
  if (mapMatch) {
    const expr = mapMatch[1]
    if (expr.startsWith('.')) {
      const key = expr.slice(1)
      return `sapply(${inputExpr}, function(x) x[["${key}"]])`
    }
    return `lapply(${inputExpr}, function(x) ${expr.replace(/\./g, 'x')})`
  }

  // to_entries
  if (filter === 'to_entries') {
    return `lapply(names(${inputExpr}), function(k) list(key=k, value=${inputExpr}[[k]]))`
  }

  // from_entries
  if (filter === 'from_entries') {
    return `setNames(lapply(${inputExpr}, function(x) x$value), sapply(${inputExpr}, function(x) x$key))`
  }

  // sort_by(.key)
  const sortByMatch = filter.match(/^sort_by\(\.(\w+)\)$/)
  if (sortByMatch) {
    return `${inputExpr}[order(sapply(${inputExpr}, function(x) x[["${sortByMatch[1]}"]]))]`
  }

  // group_by(.key)
  const groupByMatch = filter.match(/^group_by\(\.(\w+)\)$/)
  if (groupByMatch) {
    return `split(${inputExpr}, sapply(${inputExpr}, function(x) x[["${groupByMatch[1]}"]]))`
  }

  // unique
  if (filter === 'unique') {
    return `unique(${inputExpr})`
  }

  // flatten
  if (filter === 'flatten') {
    return `unlist(${inputExpr}, recursive=FALSE)`
  }

  // reverse
  if (filter === 'reverse') {
    return `rev(${inputExpr})`
  }

  // first / last
  if (filter === 'first') return `${inputExpr}[[1]]`
  if (filter === 'last') return `${inputExpr}[[length(${inputExpr})]]`

  // add
  if (filter === 'add') {
    return `Reduce(\`+\`, ${inputExpr})`
  }

  // not_null
  if (filter === 'not_null' || filter === 'values') {
    return `Filter(Negate(is.null), ${inputExpr})`
  }

  // Fallback — try as property access
  if (/^[a-zA-Z_]\w*$/.test(filter)) {
    return `${inputExpr}[["${filter}"]]`
  }

  return inputExpr
}

function formatJqOutput(rExpr, raw) {
  if (raw) {
    return `{
  .r <- ${rExpr}
  if (is.character(.r)) cat(.r, sep="\\n")
  else if (is.list(.r)) cat(sapply(.r, as.character), sep="\\n")
  else cat(as.character(.r), "\\n", sep="")
}`
  }
  return `cat(jsonlite::toJSON(${rExpr}, auto_unbox=TRUE, pretty=TRUE), "\\n", sep="")`
}
