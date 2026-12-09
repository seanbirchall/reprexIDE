// system.js — System command translators
// cd, pwd, date, sleep, env, export, which, whoami, uname, etc.

import { parseFlags } from '../helpers/flags.js'
import { wordToString, wordToR, escapeR } from '../helpers/quoting.js'

export const systemCommands = {

  cd(args) {
    if (args.length === 0) return 'setwd(Sys.getenv("HOME"))'
    const dir = wordToString(args[0])
    if (dir === '-') return 'setwd(Sys.getenv("OLDPWD"))'
    if (dir === '~') return 'setwd(Sys.getenv("HOME"))'
    return `setwd("${escapeR(dir)}")`
  },

  pwd() {
    return 'cat(getwd(), "\\n", sep="")'
  },

  date(args) {
    if (!args || args.length === 0) {
      return 'cat(format(Sys.time(), "%a %b %d %H:%M:%S %Z %Y"), "\\n", sep="")'
    }
    const strs = args.map(wordToString)
    // Handle +FORMAT
    const fmt = strs.find(s => s.startsWith('+'))
    if (fmt) {
      // Convert strftime format (same between bash and R mostly)
      return `cat(format(Sys.time(), "${escapeR(fmt.slice(1))}"), "\\n", sep="")`
    }
    return 'cat(format(Sys.time(), "%a %b %d %H:%M:%S %Z %Y"), "\\n", sep="")'
  },

  sleep(args) {
    const n = args.length > 0 ? wordToString(args[0]) : '1'
    return `Sys.sleep(${n})`
  },

  env(args) {
    if (!args || args.length === 0) {
      return '{ .e <- Sys.getenv(); cat(paste0(names(.e), "=", .e), sep="\\n") }'
    }
    // env VAR=val command — set env and run
    const strs = args.map(wordToString)
    const assigns = []
    const rest = []
    for (const s of strs) {
      if (s.includes('=') && rest.length === 0) assigns.push(s)
      else rest.push(s)
    }
    const setEnvs = assigns.map(a => {
      const [k, ...v] = a.split('=')
      return `Sys.setenv(${k}="${escapeR(v.join('='))}")`
    })
    return setEnvs.join('; ')
  },

  export(args) {
    const strs = args.map(wordToString)
    const results = []
    for (const s of strs) {
      if (s.includes('=')) {
        const [name, ...rest] = s.split('=')
        results.push(`Sys.setenv(${name}="${escapeR(rest.join('='))}")`)
      }
    }
    return results.join('; ') || ''
  },

  source(args) {
    if (args.length === 0) return `cat("source: missing file\\n", file=stderr())`
    return `source("${escapeR(wordToString(args[0]))}")`
  },

  which(args) {
    if (args.length === 0) return `cat("which: missing argument\\n", file=stderr())`
    const cmd = wordToString(args[0])
    return `cat(Sys.which("${escapeR(cmd)}"), "\\n", sep="")`
  },

  whoami() {
    return 'cat(Sys.getenv("USER"), "\\n", sep="")'
  },

  id() {
    return '{ cat(paste0("uid=", Sys.getenv("UID"), "(", Sys.getenv("USER"), ")"), "\\n", sep="") }'
  },

  hostname() {
    return 'cat(Sys.info()["nodename"], "\\n", sep="")'
  },

  uname(args) {
    if (!args || args.length === 0) {
      return 'cat(Sys.info()["sysname"], "\\n", sep="")'
    }
    const strs = args.map(wordToString)
    if (strs.includes('-a')) {
      return 'cat(paste(Sys.info()[c("sysname","nodename","release","version","machine")], collapse=" "), "\\n", sep="")'
    }
    if (strs.includes('-s')) return 'cat(Sys.info()["sysname"], "\\n", sep="")'
    if (strs.includes('-n')) return 'cat(Sys.info()["nodename"], "\\n", sep="")'
    if (strs.includes('-r')) return 'cat(Sys.info()["release"], "\\n", sep="")'
    if (strs.includes('-m')) return 'cat(Sys.info()["machine"], "\\n", sep="")'
    return 'cat(Sys.info()["sysname"], "\\n", sep="")'
  },

  seq(args) {
    const strs = args.map(wordToString)
    if (strs.length === 1) return `cat(seq_len(${strs[0]}), sep="\\n")`
    if (strs.length === 2) return `cat(seq(${strs[0]}, ${strs[1]}), sep="\\n")`
    if (strs.length === 3) return `cat(seq(${strs[0]}, ${strs[2]}, by=${strs[1]}), sep="\\n")`
    return 'cat(seq(1), sep="\\n")'
  },

  read(args) {
    const strs = args.map(wordToString)
    let prompt = '', varName = 'REPLY'
    for (let i = 0; i < strs.length; i++) {
      if (strs[i] === '-p') prompt = strs[++i]
      else if (!strs[i].startsWith('-')) varName = strs[i]
    }
    if (prompt) {
      return `${varName} <- readline(prompt="${escapeR(prompt)}")`
    }
    return `${varName} <- readline()`
  },

  exit(args) {
    const code = args.length > 0 ? wordToString(args[0]) : '0'
    if (code === '0') return 'quit(save="no")'
    return `stop("Exit code: ${code}")`
  },

  true() { return 'invisible(TRUE)' },
  false() { return 'invisible(FALSE)' },

  test(args) {
    // Handled specially in translate.js (the [ command)
    return 'invisible(TRUE)'
  },

  type(args) {
    if (args.length === 0) return `cat("type: missing argument\\n", file=stderr())`
    const cmd = wordToString(args[0])
    return `{ .w <- Sys.which("${escapeR(cmd)}"); if (nchar(.w) > 0) cat(paste("${escapeR(cmd)} is", .w), "\\n", sep="") else cat("bash: type: ${escapeR(cmd)}: not found\\n", file=stderr()) }`
  },

  alias() {
    return `stop("bash: alias: not supported in this environment")`
  },

  xargs(args) {
    const strs = args.map(wordToString)
    // xargs CMD → apply CMD to each line of piped input
    const cmd = strs[0] || 'echo'
    // We can't easily translate arbitrary xargs — just handle simple cases
    return `stop("bash: xargs: not fully supported in this environment")`
  },

  timeout(args) {
    const strs = args.map(wordToString)
    const duration = strs[0]
    const cmd = strs.slice(1).join(' ')
    return `stop("bash: timeout: command not available in this environment")`
  },

  // Process management — not available in webR
  kill() { return `stop("bash: kill: command not available in this environment")` },
  ps() { return `stop("bash: ps: command not available in this environment")` },
  sudo() { return `stop("bash: sudo: command not available in this environment")` },
  nohup() { return `stop("bash: nohup: command not available in this environment")` },
  jobs() { return `stop("bash: jobs: command not available in this environment")` },
  bg() { return `stop("bash: bg: command not available in this environment")` },
  fg() { return `stop("bash: fg: command not available in this environment")` },
  wait() { return `stop("bash: wait: command not available in this environment")` },
}
