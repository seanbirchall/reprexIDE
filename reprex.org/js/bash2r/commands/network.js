// network.js — Network command translators (curl, wget)

import { parseFlags } from '../helpers/flags.js'
import { wordToString, escapeR } from '../helpers/quoting.js'

export const networkCommands = {

  curl(args) {
    const strs = args.map(wordToString)
    let url = '', silent = false, output = null, data = null
    let method = 'GET', headers = []

    for (let i = 0; i < strs.length; i++) {
      if (strs[i] === '-s' || strs[i] === '--silent') silent = true
      else if (strs[i] === '-o' || strs[i] === '--output') output = strs[++i]
      else if (strs[i] === '-O') output = '' // use remote filename
      else if (strs[i] === '-d' || strs[i] === '--data') { data = strs[++i]; method = 'POST' }
      else if (strs[i] === '-X' || strs[i] === '--request') method = strs[++i]
      else if (strs[i] === '-H' || strs[i] === '--header') headers.push(strs[++i])
      else if (strs[i] === '-L' || strs[i] === '--location') { /* follow redirects — default in R */ }
      else if (strs[i] === '-I' || strs[i] === '--head') method = 'HEAD'
      else if (!strs[i].startsWith('-')) url = strs[i]
    }

    if (output) {
      return `download.file("${escapeR(url)}", "${escapeR(output)}", quiet=TRUE)`
    }

    // Simple GET
    if (method === 'GET' && headers.length === 0 && !data) {
      return `cat(readLines(url("${escapeR(url)}")), sep="\\n")`
    }

    // Complex requests → httr2 if available, otherwise base R
    let r = `{
  .con <- url("${escapeR(url)}")
  cat(readLines(.con), sep="\\n")
  close(.con)
}`
    return r
  },

  wget(args) {
    const { flags, positional } = parseFlags(args, {
      O: { type: 'value' },
      q: { type: 'boolean' },
      o: { type: 'value' },
    })
    if (positional.length === 0) return `cat("wget: missing URL\\n", file=stderr())`
    const url = positional[0]
    const output = flags.O || 'index.html'
    return `download.file("${escapeR(url)}", "${escapeR(output)}", quiet=TRUE)`
  },

  ping() {
    return `stop("bash: ping: command not available in this environment")`
  },

  ssh() {
    return `stop("bash: ssh: command not available in this environment")`
  },

  scp() {
    return `stop("bash: scp: command not available in this environment")`
  },

  nc() {
    return `stop("bash: nc: command not available in this environment")`
  },
}
