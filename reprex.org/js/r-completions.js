// ============================================================
// R Completions — Static Dictionaries + Ace Completer
//
// Static completions are JS-only (keywords, snippets, roxygen).
// The createRCompleter() factory returns an Ace completer that
// also queries WebR for dynamic completions.
// ============================================================

// ── R Keywords ─────────────────────────────────────────────
const R_KEYWORDS = [
  'if', 'else', 'for', 'while', 'repeat', 'in',
  'function', 'return', 'next', 'break',
  'TRUE', 'FALSE', 'NULL',
  'NA', 'NA_integer_', 'NA_real_', 'NA_complex_', 'NA_character_',
  'Inf', 'NaN',
  'library', 'require',
  'switch', 'tryCatch', 'withCallingHandlers',
  'on.exit', 'sys.call', 'match.arg',
  'invisible', 'missing', 'stop', 'warning', 'message',
  '...', '..1', '..2', '..3',
];

// ── Roxygen Tags ───────────────────────────────────────────
const ROXYGEN_TAGS = [
  '@param', '@return', '@returns', '@export', '@import',
  '@importFrom', '@examples', '@example', '@rdname',
  '@inheritParams', '@inheritDotParams', '@family',
  '@seealso', '@references', '@description', '@details',
  '@title', '@section', '@slot', '@field',
  '@name', '@aliases', '@keywords', '@usage',
  '@format', '@source', '@note', '@author',
  '@noRd', '@include', '@rawNamespace',
  '@docType', '@evalRd', '@template', '@templateVar',
];

// ── Common Base R Functions ────────────────────────────────
// These provide instant completions before WebR finishes loading
const BASE_FUNCTIONS = [
  'c', 'list', 'vector', 'matrix', 'array', 'data.frame', 'tibble',
  'print', 'cat', 'paste', 'paste0', 'sprintf', 'format',
  'length', 'nrow', 'ncol', 'dim', 'names', 'colnames', 'rownames',
  'head', 'tail', 'str', 'summary', 'class', 'typeof', 'is.null',
  'which', 'any', 'all', 'seq', 'seq_along', 'seq_len', 'rep',
  'min', 'max', 'range', 'sum', 'prod', 'mean', 'median', 'sd', 'var',
  'abs', 'sqrt', 'log', 'log2', 'log10', 'exp', 'ceiling', 'floor', 'round',
  'sort', 'order', 'rev', 'unique', 'duplicated', 'table',
  'grep', 'grepl', 'sub', 'gsub', 'regexpr', 'regmatches',
  'nchar', 'substr', 'substring', 'trimws', 'toupper', 'tolower',
  'strsplit', 'startsWith', 'endsWith',
  'ifelse', 'switch', 'do.call', 'Reduce', 'Filter', 'Map', 'Vectorize',
  'lapply', 'sapply', 'vapply', 'mapply', 'tapply', 'apply',
  'tryCatch', 'try', 'withCallingHandlers', 'simpleError', 'simpleWarning',
  'file.exists', 'file.path', 'dir.create', 'list.files', 'readLines', 'writeLines',
  'read.csv', 'write.csv', 'readRDS', 'saveRDS',
  'Sys.time', 'Sys.Date', 'Sys.getenv', 'Sys.setenv',
  'is.na', 'is.null', 'is.numeric', 'is.character', 'is.logical',
  'as.numeric', 'as.character', 'as.logical', 'as.integer', 'as.double',
  'setdiff', 'intersect', 'union', 'match', '%in%',
  'environment', 'new.env', 'parent.env', 'globalenv', 'baseenv',
  'exists', 'get', 'assign', 'rm', 'ls',
  'source', 'sys.source', 'parse', 'eval', 'deparse', 'substitute', 'quote',
  'options', 'getOption', 'on.exit',
  'library', 'require', 'loadNamespace', 'requireNamespace',
  'installed.packages', 'available.packages',
];

// ── Snippets ───────────────────────────────────────────────
const R_SNIPPETS = [
  {
    caption: 'fun',
    snippet: '${1:name} <- function(${2:args}) {\n  ${3}\n}',
    meta: 'snippet',
    score: 900,
  },
  {
    caption: 'if',
    snippet: 'if (${1:condition}) {\n  ${2}\n}',
    meta: 'snippet',
    score: 900,
  },
  {
    caption: 'ife',
    snippet: 'if (${1:condition}) {\n  ${2}\n} else {\n  ${3}\n}',
    meta: 'snippet',
    score: 900,
  },
  {
    caption: 'for',
    snippet: 'for (${1:i} in ${2:seq}) {\n  ${3}\n}',
    meta: 'snippet',
    score: 900,
  },
  {
    caption: 'while',
    snippet: 'while (${1:condition}) {\n  ${2}\n}',
    meta: 'snippet',
    score: 900,
  },
  {
    caption: 'tryCatch',
    snippet: 'tryCatch(\n  {\n    ${1}\n  },\n  error = function(e) {\n    ${2}\n  }\n)',
    meta: 'snippet',
    score: 900,
  },
  {
    caption: 'pipe',
    snippet: ' |>\n  ${1}',
    meta: 'snippet',
    score: 800,
  },
  {
    caption: 'lib',
    snippet: 'library(${1:package})',
    meta: 'snippet',
    score: 800,
  },
];

// ── Build Static Completions Array ─────────────────────────
export const STATIC_COMPLETIONS = [
  ...R_KEYWORDS.map(kw => ({
    caption: kw,
    value: kw,
    meta: 'keyword',
    score: 500,
  })),
  ...BASE_FUNCTIONS.map(fn => ({
    caption: fn,
    value: fn,
    meta: 'function',
    score: 400,
  })),
  ...ROXYGEN_TAGS.map(tag => ({
    caption: tag,
    value: tag + ' ',
    meta: 'roxygen',
    score: 300,
  })),
  ...R_SNIPPETS,
];

// ── Completion Context Detection ───────────────────────────

/**
 * Figure out what kind of completion we need based on cursor position.
 *
 * @param {string} line - Full line text
 * @param {number} col - Cursor column
 * @param {Object} [session] - Ace session (enables multi-line function detection)
 * @param {number} [row] - Current row (required if session is provided)
 * @returns {{ type: string, packageName?: string, objectName?: string, functionName?: string }}
 */
export function detectCompletionContext(line, col, session, row) {
  const before = line.substring(0, col);

  // package::fun or package:::fun
  const nsMatch = before.match(/(\w[\w.]*):::?(\w*)$/);
  if (nsMatch) {
    return { type: 'namespace', packageName: nsMatch[1], prefix: nsMatch[2] };
  }

  // object$member, object@slot, or object[["member
  const memberMatch = before.match(/([\w.]+)(?:\$|@|\[\[['"]?)(\w*)$/);
  if (memberMatch) {
    return { type: 'member', objectName: memberMatch[1], prefix: memberMatch[2] };
  }

  // Inside function call — detect which function and which argument
  // Use multi-line version if session is available
  const funcCtx = session
    ? findEnclosingFunctionCallML(session, row, col)
    : findEnclosingFunctionCall(line, col);
  if (funcCtx) {
    return { type: 'argument', ...funcCtx };
  }

  // After @, inside roxygen comment
  if (/^#'\s.*@\w*$/.test(before)) {
    return { type: 'roxygen' };
  }

  return { type: 'general' };
}

/**
 * Walk backward through the line to find the enclosing function call.
 * Single-line only — use findEnclosingFunctionCallML for multi-line support.
 * Returns { functionName, argIndex } or null.
 */
export function findEnclosingFunctionCall(line, col) {
  let depth = 0;
  let argIndex = 0;

  for (let i = col - 1; i >= 0; i--) {
    const ch = line[i];
    if (ch === ')' || ch === ']') depth++;
    else if (ch === '(' || ch === '[') {
      if (depth === 0) {
        // Found the opening paren — now get the function name
        const before = line.substring(0, i);
        const fnMatch = before.match(/([\w.]+)\s*$/);
        if (fnMatch) {
          return {
            functionName: fnMatch[1],
            argIndex,
            openParenCol: i,
          };
        }
        return null;
      }
      depth--;
    } else if (ch === ',' && depth === 0) {
      argIndex++;
    }
  }
  return null;
}

/**
 * Multi-line version: walk backward across lines to find the enclosing
 * function call. Handles cases like:
 *
 *   summarize(
 *     n = n(),
 *     mean_val = |   <-- cursor here, finds "summarize"
 *   )
 *
 * @param {Object} session - Ace session (needs getLine, getLength)
 * @param {number} row - Current row
 * @param {number} col - Current column
 * @returns {{ functionName: string, argIndex: number, openRow: number, openCol: number } | null}
 */
export function findEnclosingFunctionCallML(session, row, col) {
  let depth = 0;
  let argIndex = 0;

  for (let r = row; r >= 0; r--) {
    const line = session.getLine(r);
    const startCol = (r === row) ? col - 1 : line.length - 1;

    // Compute string ranges and comment start once per line (O(n)),
    // then use fast lookups per character instead of rescanning.
    const commentPos = _findCommentStart(line);
    const stringRanges = _getStringRanges(line);
    const endCol = Math.min(startCol, commentPos - 1);

    for (let i = endCol; i >= 0; i--) {
      const ch = line[i];

      // Skip characters inside strings (O(k) where k = number of string ranges)
      if (_isInRange(i, stringRanges)) continue;

      if (ch === ')' || ch === ']' || ch === '}') {
        depth++;
      } else if (ch === '(' || ch === '[' || ch === '{') {
        if (depth === 0) {
          if (ch !== '(') return null; // [ or { aren't function calls
          // Found the unmatched ( — look for function name before it
          const before = line.substring(0, i);
          const fnMatch = before.match(/([\w.]+)\s*$/);
          if (fnMatch) {
            return {
              functionName: fnMatch[1],
              argIndex,
              openRow: r,
              openCol: i,
            };
          }
          return null;
        }
        depth--;
      } else if (ch === ',' && depth === 0) {
        argIndex++;
      }
    }
  }
  return null;
}

/**
 * Find where a # comment starts on a line, respecting strings.
 * Returns line.length if no comment.
 */
function _findCommentStart(line) {
  let inStr = false;
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inStr) {
      if (ch === '\\') { i++; continue; }
      if (ch === q) inStr = false;
    } else {
      if (ch === '"' || ch === "'" || ch === '`') { inStr = true; q = ch; }
      else if (ch === '#') return i;
    }
  }
  return line.length;
}

/**
 * Get string literal ranges in a line as [start, end) pairs.
 * Computed once per line, then used for fast position lookups.
 */
function _getStringRanges(line) {
  const ranges = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const start = i;
      const q = ch;
      i++;
      while (i < line.length) {
        if (line[i] === '\\') { i += 2; continue; }
        if (line[i] === q) { i++; break; }
        i++;
      }
      ranges.push([start, i]);
    } else if (ch === '#') {
      break; // rest is comment
    } else {
      i++;
    }
  }
  return ranges;
}

/**
 * Check if a position falls inside any of the given [start, end) ranges.
 */
function _isInRange(pos, ranges) {
  for (const [s, e] of ranges) {
    if (pos >= s && pos < e) return true;
  }
  return false;
}

// ── WebR-Backed Ace Completer ──────────────────────────────

/**
 * Create an Ace completer that uses WebR for dynamic completions.
 *
 * @param {WebRCompletionBridge} bridge
 * @returns {Object} Ace completer
 */
export function createRCompleter(bridge) {
  let debounceTimer = null;
  let inflightCancel = null;

  return {
    // Override Ace's default identifier regex which includes $ and @.
    // Without this, typing iris$ gives prefix "iris$" instead of "",
    // causing Ace to filter out all member completions.
    identifierRegexps: [/[a-zA-Z_.0-9]/],
    getCompletions(editor, session, pos, prefix, callback) {
      // R files only
      if (!(session.$modeId || '').endsWith('/r')) return callback(null, []);

      // Debounce — cancel previous request
      if (debounceTimer) clearTimeout(debounceTimer);
      if (inflightCancel) inflightCancel();

      const line = session.getLine(pos.row);
      const ctx = detectCompletionContext(line, pos.column, session, pos.row);

      // Only require a typed prefix for general context.
      // Member ($, @, [[), namespace (::), and argument contexts
      // should fire even when Ace's prefix is empty.
      if (prefix.length < 1 && ctx.type === 'general') {
        return callback(null, []);
      }

      const doFetch = async () => {
        let cancelled = false;
        inflightCancel = () => { cancelled = true; };

        try {
          let results = [];

          switch (ctx.type) {
            case 'namespace':
              results = await bridge.getNamespaceCompletions(
                ctx.packageName, ctx.prefix
              );
              break;

            case 'member':
              results = await bridge.getMemberCompletions(
                ctx.objectName, ctx.prefix
              );
              break;

            case 'argument':
              results = await bridge.getArgumentCompletions(
                ctx.functionName, prefix
              );
              break;

            case 'general':
            default:
              results = await bridge.getCompletions(line, pos.column);
              break;
          }

          if (!cancelled) {
            callback(null, results.map(r => _toAceCompletion(r, bridge)));
          }
        } catch (e) {
          if (!cancelled) {
            console.warn('[completer] WebR error:', e.message);
            callback(null, []);
          }
        }
      };

      // Scoped contexts (member, namespace, argument) are triggered
      // explicitly by typing $, ::, [[, or (. Fetch immediately so
      // results arrive before Ace closes the empty popup.
      // General context debounces to avoid flooding WebR during typing.
      if (ctx.type !== 'general') {
        doFetch();
      } else {
        debounceTimer = setTimeout(doFetch, 120);
      }
    },

    getDocTooltip(item) {
      // Return the item object so Ace reads item.docHTML as HTML.
      // Returning the string directly makes Ace render it as plain text.
      return item.docHTML ? item : null;
    },
  };
}

/**
 * Convert a rich completion result to Ace's completion format.
 * Populates meta label, score, and docHTML tooltip.
 */
function _toAceCompletion(r, bridge) {
  const item = {
    caption: r.value,
    meta: r.meta || r.type || 'object',
    score: r.score || 600,
  };

  if (r.type === 'function') {
    // Insert function with parens and cursor inside: filter(|)
    item.snippet = r.value + '($0)';

    // Show the signature in a doc tooltip (non-blocking cache lookup)
    const cached = bridge.signatureCache.get(r.value);
    if (cached) {
      item.docHTML = _formatDocHTML(cached.signature);
    }
  } else {
    item.value = r.value;
  }

  return item;
}

/**
 * Format a function signature as HTML for the Ace doc tooltip.
 */
function _formatDocHTML(signature) {
  const escaped = signature
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<div class="completion-doc"><code>${escaped}</code></div>`;
}