// text.js — Text processing command translators
// All output uses cat() to produce bash-identical output

import { parseFlags } from '../helpers/flags.js'
import { wordToString, wordToR, escapeR } from '../helpers/quoting.js'
import { PIPE_SENTINEL } from '../helpers/pipes.js'

export const textCommands = {

  echo(args) {
    if (args.length === 0) return 'cat("\\n")'
    const strs = args.map(wordToString)

    // Handle -n (no trailing newline) and -e (interpret escapes)
    let noNewline = false
    let startIdx = 0
    if (strs[0] === '-n') { noNewline = true; startIdx = 1 }
    if (strs[0] === '-e') { startIdx = 1 }

    const rArgs = args.slice(startIdx).map(wordToR)
    if (noNewline) return `cat(${rArgs.join(', ')}, sep=" ")`
    if (rArgs.length === 1) return `cat(${rArgs[0]}, "\\n", sep="")`
    return `cat(paste(${rArgs.join(', ')}), "\\n", sep="")`
  },

  grep(args) {
    const { flags, positional, raw } = parseFlags(args, {
      i: { type: 'boolean' },
      v: { type: 'boolean' },
      c: { type: 'boolean' },
      l: { type: 'boolean' },
      n: { type: 'boolean' },
      r: { type: 'boolean' },
      R: { type: 'boolean' },
      q: { type: 'boolean' },
      E: { type: 'boolean' },
      o: { type: 'boolean' },
      w: { type: 'boolean' },
      e: { type: 'value' },
    })

    const pattern = flags.e || positional[0] || ''
    const fileRaw = flags.e ? raw : raw.slice(1)
    const fileArgs = flags.e ? positional : positional.slice(1)
    const file = fileArgs[0]
    const ignoreCase = flags.i ? ', ignore.case=TRUE' : ''
    const invert = flags.v ? ', invert=TRUE' : ''
    const escapedPattern = escapeR(pattern)

    // Input source — use wordToR for variable support
    const input = file ? `readLines(${wordToR(fileRaw[0])})` : PIPE_SENTINEL

    if (flags.q) {
      return `invisible(any(grepl("${escapedPattern}", ${input}${ignoreCase})))`
    }
    if (flags.c) {
      const base = `length(grep("${escapedPattern}", ${input}${ignoreCase}${invert}))`
      return `cat(${base}, "\\n", sep="")`
    }
    if (flags.l) {
      return `if (any(grepl("${escapedPattern}", ${input}${ignoreCase}))) cat("${escapeR(file || '')}", "\\n", sep="")`
    }
    if (flags.o) {
      return `cat(unlist(regmatches(${input}, gregexpr("${escapedPattern}", ${input}${ignoreCase}))), sep="\\n")`
    }

    const base = `grep("${escapedPattern}", ${input}, value=TRUE${ignoreCase}${invert})`
    if (flags.n) {
      return `{
  .lines <- ${input}
  .matches <- grep("${escapedPattern}", .lines${ignoreCase}${invert})
  cat(paste0(.matches, ":", .lines[.matches]), sep="\\n")
}`
    }
    return `cat(${base}, sep="\\n")`
  },

  sed(args) {
    const strs = args.map(wordToString)
    let inPlace = false
    let expr = null
    const files = []

    for (let i = 0; i < strs.length; i++) {
      if (strs[i] === '-i' || strs[i] === '--in-place') {
        inPlace = true
      } else if (strs[i] === '-e') {
        expr = strs[++i]
      } else if (strs[i].startsWith('s/') || strs[i].startsWith('s|') || strs[i].startsWith('s#')) {
        expr = strs[i]
      } else if (!strs[i].startsWith('-')) {
        files.push(strs[i])
      }
    }

    if (!expr) return `cat("sed: no expression\\n", file=stderr())`

    const sep = expr[1]
    const parts = expr.split(sep)
    const pattern = escapeR(parts[1] || '')
    const replacement = escapeR(parts[2] || '')
    const global = parts[3]?.includes('g')
    const fn = global ? 'gsub' : 'sub'

    const input = files.length > 0
      ? `readLines("${escapeR(files[0])}")`
      : PIPE_SENTINEL

    if (inPlace && files.length > 0) {
      return `{ .lines <- readLines("${escapeR(files[0])}"); writeLines(${fn}("${pattern}", "${replacement}", .lines), "${escapeR(files[0])}") }`
    }

    return `cat(${fn}("${pattern}", "${replacement}", ${input}), sep="\\n")`
  },

  awk(args) {
    const strs = args.map(wordToString)
    let program = null, fieldSep = null
    const files = []

    for (let i = 0; i < strs.length; i++) {
      if (strs[i] === '-F') {
        fieldSep = strs[++i]
      } else if (strs[i].startsWith('-F')) {
        fieldSep = strs[i].slice(2)
      } else if (!strs[i].startsWith('-') && program === null) {
        program = strs[i]
      } else if (!strs[i].startsWith('-')) {
        files.push(strs[i])
      }
    }

    if (!program) return `cat("awk: no program\\n", file=stderr())`

    const sep = fieldSep ? `"${escapeR(fieldSep)}"` : '"\\\\s+"'
    const input = files.length > 0
      ? `readLines("${escapeR(files[0])}")`
      : PIPE_SENTINEL

    // Parse common awk patterns
    // {print $N}
    const printMatch = program.match(/^\{?\s*print\s+\$(\d+)\s*\}?$/)
    if (printMatch) {
      const field = parseInt(printMatch[1])
      return `cat(sapply(strsplit(${input}, ${sep}), function(x) x[${field}]), sep="\\n")`
    }

    // {print $0} or {print}
    if (/^\{?\s*print(\s+\$0)?\s*\}?$/.test(program)) {
      return `cat(${input}, sep="\\n")`
    }

    // {print $N, $M} or {print $N "\t" $M}
    const multiPrint = program.match(/^\{?\s*print\s+(.*)\}?$/)
    if (multiPrint) {
      const fields = multiPrint[1]
      const fieldRefs = fields.match(/\$\d+/g)
      if (fieldRefs) {
        const indices = fieldRefs.map(f => `x[${f.slice(1)}]`)
        return `cat(sapply(strsplit(${input}, ${sep}), function(x) paste(${indices.join(', ')})), sep="\\n")`
      }
    }

    // /pattern/ {print}
    const filterPrint = program.match(/^\/(.+)\/\s*\{?\s*print(\s+\$0)?\s*\}?$/)
    if (filterPrint) {
      return `cat(grep("${escapeR(filterPrint[1])}", ${input}, value=TRUE), sep="\\n")`
    }

    // /pattern/ {print $N}
    const filterFieldPrint = program.match(/^\/(.+)\/\s*\{?\s*print\s+\$(\d+)\s*\}?$/)
    if (filterFieldPrint) {
      const pat = escapeR(filterFieldPrint[1])
      const field = parseInt(filterFieldPrint[2])
      return `cat(sapply(strsplit(grep("${pat}", ${input}, value=TRUE), ${sep}), function(x) x[${field}]), sep="\\n")`
    }

    // NR==N — print line N
    const nrMatch = program.match(/^NR\s*==\s*(\d+)$/)
    if (nrMatch) {
      return `cat(${input}[${nrMatch[1]}], "\\n", sep="")`
    }

    // END{print NR} — count lines
    if (/END\s*\{\s*print\s+NR\s*\}/.test(program)) {
      return `cat(length(${input}), "\\n", sep="")`
    }

    // BEGIN/END with simple prints — fallback
    // Unsupported complex awk
    return `stop("bash: awk: complex awk programs are not fully supported")`
  },

  cut(args) {
    const { flags } = parseFlags(args, {
      d: { type: 'value', default: '\t' },
      f: { type: 'value' },
      c: { type: 'value' },
    })

    const input = PIPE_SENTINEL

    if (flags.c) {
      // Character ranges
      const range = flags.c
      if (range.includes('-')) {
        const [start, end] = range.split('-').map(Number)
        if (end) {
          return `cat(substr(${input}, ${start}, ${end}), sep="\\n")`
        }
        return `cat(substring(${input}, ${start}), sep="\\n")`
      }
      return `cat(substr(${input}, ${range}, ${range}), sep="\\n")`
    }

    const delim = escapeR(flags.d)
    const fields = flags.f

    if (fields) {
      // Handle field ranges: 1,3 or 1-3 or just 2
      if (fields.includes(',')) {
        const indices = fields.split(',').map(Number)
        const rIndices = indices.map(i => `x[${i}]`).join(', ')
        return `cat(sapply(strsplit(${input}, "${delim}"), function(x) paste(${rIndices}, collapse="${delim}")), sep="\\n")`
      }
      if (fields.includes('-')) {
        const [start, end] = fields.split('-').map(Number)
        return `cat(sapply(strsplit(${input}, "${delim}"), function(x) paste(x[${start}:${end}], collapse="${delim}")), sep="\\n")`
      }
      const fieldIdx = parseInt(fields)
      return `cat(sapply(strsplit(${input}, "${delim}"), function(x) x[${fieldIdx}]), sep="\\n")`
    }

    return `cat(${input}, sep="\\n")`
  },

  sort(args) {
    const { flags, positional, raw } = parseFlags(args, {
      r: { type: 'boolean' },
      n: { type: 'boolean' },
      u: { type: 'boolean' },
      k: { type: 'value' },
      t: { type: 'value' },
    })
    const input = positional.length > 0
      ? `readLines(${wordToR(raw[0])})`
      : PIPE_SENTINEL

    let expr = input
    if (flags.n) {
      expr = `sort(as.numeric(${expr}), na.last=TRUE${flags.r ? ', decreasing=TRUE' : ''})`
    } else {
      expr = `sort(${expr}${flags.r ? ', decreasing=TRUE' : ''})`
    }
    if (flags.u) expr = `unique(${expr})`
    return `cat(${expr}, sep="\\n")`
  },

  uniq(args) {
    const { flags, positional } = parseFlags(args, {
      c: { type: 'boolean' },
      d: { type: 'boolean' },
      u: { type: 'boolean' },
    })
    const input = positional.length > 0
      ? `readLines("${escapeR(positional[0])}")`
      : PIPE_SENTINEL

    if (flags.c) {
      return `{ .x <- rle(${input}); cat(paste0(formatC(.x$lengths, width=7), " ", .x$values), sep="\\n") }`
    }
    if (flags.d) {
      return `cat(rle(${input})$values[rle(${input})$lengths > 1], sep="\\n")`
    }
    if (flags.u) {
      return `cat(rle(${input})$values[rle(${input})$lengths == 1], sep="\\n")`
    }
    return `cat(rle(${input})$values, sep="\\n")`
  },

  tr(args) {
    const strs = args.map(wordToString)
    let delete_ = false, squeeze = false
    const sets = []

    for (let i = 0; i < strs.length; i++) {
      if (strs[i] === '-d') delete_ = true
      else if (strs[i] === '-s') squeeze = true
      else sets.push(strs[i])
    }

    const input = PIPE_SENTINEL
    const set1 = sets[0] || ''
    const set2 = sets[1] || ''

    // Handle character class shortcuts
    if (set1 === '[:upper:]' && set2 === '[:lower:]') {
      return `cat(tolower(${input}), sep="\\n")`
    }
    if (set1 === '[:lower:]' && set2 === '[:upper:]') {
      return `cat(toupper(${input}), sep="\\n")`
    }
    if (set1 === 'a-z' && set2 === 'A-Z') {
      return `cat(toupper(${input}), sep="\\n")`
    }
    if (set1 === 'A-Z' && set2 === 'a-z') {
      return `cat(tolower(${input}), sep="\\n")`
    }

    if (delete_) {
      return `cat(gsub("[${escapeR(set1)}]", "", ${input}), sep="\\n")`
    }
    if (squeeze && !set2) {
      return `cat(gsub("([${escapeR(set1)}])\\\\1+", "\\\\1", ${input}), sep="\\n")`
    }

    return `cat(chartr("${escapeR(set1)}", "${escapeR(set2)}", ${input}), sep="\\n")`
  },

  wc(args) {
    const { flags, positional, raw } = parseFlags(args, {
      l: { type: 'boolean' },
      w: { type: 'boolean' },
      c: { type: 'boolean' },
      m: { type: 'boolean' },
    })

    const fileR = positional.length > 0 ? wordToR(raw[0]) : null
    const input = fileR ? `readLines(${fileR})` : PIPE_SENTINEL

    if (flags.l) {
      const count = `length(${input})`
      return fileR
        ? `cat(paste(${count}, ${fileR}), "\\n", sep="")`
        : `cat(${count}, "\\n", sep="")`
    }
    if (flags.w) {
      const count = `sum(lengths(strsplit(${input}, "\\\\s+")))`
      return fileR
        ? `cat(paste(${count}, ${fileR}), "\\n", sep="")`
        : `cat(${count}, "\\n", sep="")`
    }
    if (flags.c || flags.m) {
      const count = `sum(nchar(${input}) + 1)`
      return fileR
        ? `cat(paste(${count}, ${fileR}), "\\n", sep="")`
        : `cat(${count}, "\\n", sep="")`
    }
    // Default: lines, words, chars
    if (fileR) {
      return `{
  .lines <- ${input}
  .l <- length(.lines)
  .w <- sum(lengths(strsplit(.lines, "\\\\s+")))
  .c <- sum(nchar(.lines) + 1)
  cat(paste(.l, .w, .c, ${fileR}), "\\n", sep="")
}`
    }
    return `{
  .lines <- ${input}
  .l <- length(.lines)
  .w <- sum(lengths(strsplit(.lines, "\\\\s+")))
  .c <- sum(nchar(.lines) + 1)
  cat(paste(.l, .w, .c), "\\n", sep="")
}`
  },

  head(args) {
    const { flags, positional, raw } = parseFlags(args, {
      n: { type: 'value', default: '10' },
    })
    let n = parseInt(flags.n) || 10

    if (positional.length > 0) {
      const fileR = wordToR(raw[0])
      return `cat(readLines(${fileR}, n=${n}), sep="\\n")`
    }
    return `cat(head(${PIPE_SENTINEL}, ${n}), sep="\\n")`
  },

  tail(args) {
    const { flags, positional, raw } = parseFlags(args, {
      n: { type: 'value', default: '10' },
      f: { type: 'boolean' },
    })
    let n = parseInt(flags.n) || 10

    const input = positional.length > 0
      ? `readLines(${wordToR(raw[0])})`
      : PIPE_SENTINEL

    return `cat(tail(${input}, ${n}), sep="\\n")`
  },

  printf(args) {
    const strs = args.map(wordToString)
    if (strs.length === 0) return ''
    const format = strs[0]
    const fmtArgs = strs.slice(1).map(a => {
      if (/^\d+$/.test(a)) return a
      if (/^\d+\.\d+$/.test(a)) return a
      return `"${escapeR(a)}"`
    })
    // Convert bash format specifiers to R sprintf
    const rFmt = format.replace(/\\n/g, '\n').replace(/\\t/g, '\t')
    if (fmtArgs.length > 0) {
      return `cat(sprintf("${escapeR(rFmt)}", ${fmtArgs.join(', ')}))`
    }
    return `cat("${escapeR(rFmt)}")`
  },

  tee(args) {
    const { flags, positional } = parseFlags(args, {
      a: { type: 'boolean' },
    })
    if (positional.length === 0) return `cat(${PIPE_SENTINEL}, sep="\\n")`
    const file = escapeR(positional[0])
    const append = flags.a
    return `{ .x <- ${PIPE_SENTINEL}; writeLines(.x, con("${file}"${append ? ', open="a"' : ''})); cat(.x, sep="\\n") }`
  },

  diff(args) {
    const { flags, positional } = parseFlags(args, {
      u: { type: 'boolean' },
      q: { type: 'boolean' },
    })
    if (positional.length < 2) return `cat("diff: missing operand\\n", file=stderr())`
    const file1 = escapeR(positional[0])
    const file2 = escapeR(positional[1])
    if (flags.q) {
      return `{ .a <- readLines("${file1}"); .b <- readLines("${file2}"); if (!identical(.a, .b)) cat("Files ${file1} and ${file2} differ\\n") }`
    }
    return `{
  .a <- readLines("${file1}")
  .b <- readLines("${file2}")
  .d <- which(.a != .b | seq_along(.a) > length(.b) | seq_along(.b) > length(.a))
  if (length(.d) > 0) {
    for (.i in .d) {
      if (.i <= length(.a)) cat(paste0("< ", .a[.i]), "\\n", sep="")
      cat("---\\n")
      if (.i <= length(.b)) cat(paste0("> ", .b[.i]), "\\n", sep="")
    }
  }
}`
  },

  paste(args) {
    // Note: this is bash paste command (merge lines), not R paste()
    const { flags, positional } = parseFlags(args, {
      d: { type: 'value', default: '\t' },
      s: { type: 'boolean' },
    })
    if (positional.length < 2) {
      const input = positional.length > 0
        ? `readLines("${escapeR(positional[0])}")`
        : PIPE_SENTINEL
      return `cat(paste(${input}, collapse="${escapeR(flags.d)}"), "\\n", sep="")`
    }
    const reads = positional.map(f => `readLines("${escapeR(f)}")`).join(', ')
    return `cat(do.call(paste, c(list(${reads}), sep="${escapeR(flags.d)}")), sep="\\n")`
  },

  column(args) {
    const { flags } = parseFlags(args, {
      t: { type: 'boolean' },
      s: { type: 'value', default: ' ' },
    })
    const input = PIPE_SENTINEL
    if (flags.t) {
      return `{
  .lines <- strsplit(${input}, "${escapeR(flags.s)}")
  .ncol <- max(lengths(.lines))
  .widths <- rep(0, .ncol)
  for (.l in .lines) for (.i in seq_along(.l)) .widths[.i] <- max(.widths[.i], nchar(.l[.i]))
  .fmt <- paste0("%-", .widths, "s", collapse="  ")
  for (.l in .lines) cat(do.call(sprintf, c(list(.fmt), .l, rep("", .ncol - length(.l)))), "\\n", sep="")
}`
    }
    return `cat(${input}, sep="\\n")`
  },
}
