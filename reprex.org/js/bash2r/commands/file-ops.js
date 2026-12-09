// file-ops.js — File operation command translators
// All output uses cat() to produce bash-identical output

import { parseFlags } from '../helpers/flags.js'
import { wordToString, wordToR, escapeR } from '../helpers/quoting.js'
import { PIPE_SENTINEL } from '../helpers/pipes.js'

export const fileOpsCommands = {

  cat(args) {
    if (args.length === 0) return `cat(${PIPE_SENTINEL}, sep="\\n")`
    const { positional, raw } = parseFlags(args, {
      n: { type: 'boolean' }, // number lines
    })
    if (positional.length === 0) return `cat(${PIPE_SENTINEL}, sep="\\n")`
    if (positional.length === 1) {
      const fileR = wordToR(raw[0])
      return `cat(readLines(${fileR}), sep="\\n")`
    }
    // Multiple files
    const reads = raw.map(f => `readLines(${wordToR(f)})`).join(', ')
    return `cat(c(${reads}), sep="\\n")`
  },

  ls(args) {
    const { flags, positional } = parseFlags(args, {
      l: { type: 'boolean' },
      a: { type: 'boolean' },
      la: { type: 'boolean' },
      al: { type: 'boolean' },
      R: { type: 'boolean' },
      '1': { type: 'boolean' },
    })
    const path = positional[0] || '.'
    const long = flags.l || flags.la || flags.al
    const all = flags.a || flags.la || flags.al
    const recursive = flags.R

    if (long) {
      return `{
  .files <- list.files("${escapeR(path)}", full.names=TRUE${all ? ', all.files=TRUE' : ''}${recursive ? ', recursive=TRUE' : ''})
  .info <- file.info(.files)
  .perms <- ifelse(.info$isdir, "d", "-")
  .sizes <- format(.info$size, width=8, justify="right")
  .dates <- format(.info$mtime, "%b %d %H:%M")
  cat(paste(.perms, .sizes, .dates, basename(.files)), sep="\\n")
}`
    }
    return `cat(list.files("${escapeR(path)}"${all ? ', all.files=TRUE' : ''}${recursive ? ', recursive=TRUE' : ''}), sep="\\n")`
  },

  cp(args) {
    const { flags, positional } = parseFlags(args, {
      r: { type: 'boolean' },
      R: { type: 'boolean' },
      f: { type: 'boolean' },
      v: { type: 'boolean' },
    })
    const recursive = flags.r || flags.R
    if (positional.length < 2) return `cat("cp: missing operand\\n", file=stderr())`
    const src = escapeR(positional[0])
    const dst = escapeR(positional[1])
    if (recursive) {
      return `invisible(file.copy("${src}", "${dst}", recursive=TRUE))`
    }
    return `invisible(file.copy("${src}", "${dst}"))`
  },

  mv(args) {
    const { positional } = parseFlags(args, {
      f: { type: 'boolean' },
      v: { type: 'boolean' },
    })
    if (positional.length < 2) return `cat("mv: missing operand\\n", file=stderr())`
    return `invisible(file.rename("${escapeR(positional[0])}", "${escapeR(positional[1])}"))`
  },

  rm(args) {
    const { flags, positional } = parseFlags(args, {
      r: { type: 'boolean' },
      R: { type: 'boolean' },
      f: { type: 'boolean' },
      rf: { type: 'boolean' },
      fr: { type: 'boolean' },
    })
    if (positional.length === 0) return `cat("rm: missing operand\\n", file=stderr())`
    const recursive = flags.r || flags.R || flags.rf || flags.fr
    const files = positional.map(f => `"${escapeR(f)}"`).join(', ')
    if (recursive) {
      return `invisible(unlink(c(${files}), recursive=TRUE))`
    }
    return `invisible(file.remove(c(${files})))`
  },

  mkdir(args) {
    const { flags, positional } = parseFlags(args, {
      p: { type: 'boolean' },
    })
    if (positional.length === 0) return `cat("mkdir: missing operand\\n", file=stderr())`
    const dirs = positional.map(d => `"${escapeR(d)}"`).join(', ')
    return `invisible(sapply(c(${dirs}), dir.create${flags.p ? ', recursive=TRUE' : ''}))`
  },

  touch(args) {
    const { positional } = parseFlags(args, {})
    if (positional.length === 0) return `cat("touch: missing operand\\n", file=stderr())`
    const files = positional.map(f => `"${escapeR(f)}"`).join(', ')
    return `invisible(sapply(c(${files}), function(f) if (!file.exists(f)) file.create(f) else Sys.setFileTime(f, Sys.time())))`
  },

  chmod(args) {
    const { positional } = parseFlags(args, {
      R: { type: 'boolean' },
    })
    if (positional.length < 2) return `cat("chmod: missing operand\\n", file=stderr())`
    const mode = positional[0]
    const files = positional.slice(1).map(f => `"${escapeR(f)}"`).join(', ')
    return `invisible(Sys.chmod(c(${files}), "${escapeR(mode)}"))`
  },

  find(args) {
    const strs = args.map(wordToString)
    let path = '.', pattern = null, type = null, name = null, maxdepth = null

    for (let i = 0; i < strs.length; i++) {
      if (strs[i] === '-name') {
        name = strs[++i]
      } else if (strs[i] === '-type') {
        type = strs[++i]
      } else if (strs[i] === '-maxdepth') {
        maxdepth = parseInt(strs[++i])
      } else if (!strs[i].startsWith('-')) {
        path = strs[i]
      }
    }

    // Convert glob pattern to regex
    if (name) {
      pattern = name.replace(/\./g, '\\\\.').replace(/\*/g, '.*').replace(/\?/g, '.')
    }

    let recursive = maxdepth !== 0
    let rCode = `list.files("${escapeR(path)}"${pattern ? `, pattern="${escapeR(pattern)}"` : ''}, recursive=${recursive ? 'TRUE' : 'FALSE'}, full.names=TRUE)`

    if (type === 'f') {
      rCode = `{ .f <- ${rCode}; .f[!file.info(.f)$isdir] }`
    } else if (type === 'd') {
      rCode = `{ .f <- ${rCode}; .f[file.info(.f)$isdir] }`
    }

    return `cat(${rCode}, sep="\\n")`
  },

  ln(args) {
    const { flags, positional } = parseFlags(args, {
      s: { type: 'boolean' },
      f: { type: 'boolean' },
    })
    if (positional.length < 2) return `cat("ln: missing operand\\n", file=stderr())`
    const target = escapeR(positional[0])
    const link = escapeR(positional[1])
    if (flags.s) {
      return `file.symlink("${target}", "${link}")`
    }
    return `file.link("${target}", "${link}")`
  },

  basename(args) {
    const strs = args.map(wordToString)
    if (strs.length === 0) return `cat("basename: missing operand\\n", file=stderr())`
    const path = strs[0]
    const suffix = strs[1]
    let r = `basename("${escapeR(path)}")`
    if (suffix) {
      r = `sub("${escapeR(suffix)}$", "", ${r})`
    }
    return `cat(${r}, "\\n", sep="")`
  },

  dirname(args) {
    const strs = args.map(wordToString)
    if (strs.length === 0) return `cat("dirname: missing operand\\n", file=stderr())`
    return `cat(dirname("${escapeR(strs[0])}"), "\\n", sep="")`
  },

  realpath(args) {
    const strs = args.map(wordToString)
    if (strs.length === 0) return `cat("realpath: missing operand\\n", file=stderr())`
    return `cat(normalizePath("${escapeR(strs[0])}"), "\\n", sep="")`
  },

  mktemp(args) {
    const { flags } = parseFlags(args, {
      d: { type: 'boolean' },
    })
    if (flags.d) {
      return `{ .d <- tempdir(); cat(.d, "\\n", sep="") }`
    }
    return `{ .f <- tempfile(); file.create(.f); cat(.f, "\\n", sep="") }`
  },

  stat(args) {
    const { positional } = parseFlags(args, {})
    if (positional.length === 0) return `cat("stat: missing operand\\n", file=stderr())`
    const file = escapeR(positional[0])
    return `{
  .i <- file.info("${file}")
  cat(paste0("  File: ", "${file}"), "\\n", sep="")
  cat(paste0("  Size: ", .i$size), "\\n", sep="")
  cat(paste0("Modify: ", .i$mtime), "\\n", sep="")
  cat(paste0("  Mode: ", .i$mode), "\\n", sep="")
}`
  },

  du(args) {
    const { flags, positional } = parseFlags(args, {
      s: { type: 'boolean' },
      h: { type: 'boolean' },
      sh: { type: 'boolean' },
    })
    const path = positional[0] || '.'
    const human = flags.h || flags.sh
    return `{
  .files <- list.files("${escapeR(path)}", recursive=TRUE, full.names=TRUE)
  .total <- sum(file.size(.files), na.rm=TRUE)
  ${human
    ? `.size <- if (.total > 1e9) paste0(round(.total/1e9, 1), "G") else if (.total > 1e6) paste0(round(.total/1e6, 1), "M") else if (.total > 1e3) paste0(round(.total/1e3, 1), "K") else paste0(.total, "B")`
    : `.size <- as.character(.total)`
  }
  cat(.size, "\\t", "${escapeR(path)}", "\\n", sep="")
}`
  },

  df(args) {
    return `stop("bash: df: command not available in this environment")`
  },
}
