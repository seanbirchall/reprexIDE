// ============================================================
// R Indent Engine
//
// Pure JS — no WebR dependency.
// Closely follows RStudio's r_code_model.js getNextLineIndent()
// and r_matching_brace_outdent.js logic.
//
// The algorithm (mirroring RStudio):
//   1. Check for multi-line strings (no indent change)
//   2. Determine if prev line ends with an operator → continuationIndent
//   3. Check for control flow keywords without braces (if/while/for/function)
//   4. Walk backward to find bracket context ( [ { or statement start
//   5. Return context indent + continuationIndent
//
// Key insight from RStudio: continuationIndent is determined ONCE from
// the previous line, then the bracket/statement walk provides the BASE
// indent. This prevents stacking continuation indent on every line.
//
// Reference:
//   rstudio/src/gwt/acesupport/acemode/r_code_model.js
//   rstudio/src/gwt/acesupport/acemode/r_matching_brace_outdent.js
// ============================================================

export class RIndentEngine {
  /**
   * @param {AceDocument} doc - The Ace document
   * @param {Object} options
   * @param {number} options.tabSize - Indent width (default 2)
   * @param {boolean} options.useSoftTabs - Use spaces (default true)
   */
  constructor(doc, options = {}) {
    this.doc = doc;
    this.tabSize = options.tabSize ?? 2;
    this.useSoftTabs = options.useSoftTabs ?? true;
    this.tab = this.useSoftTabs ? ' '.repeat(this.tabSize) : '\t';

    // Bracket state cache: _bracketCache[row] = bracket stack after row
    // Built via forward scan, invalidated on edits.
    this._bracketCache = [];
    this._cacheValidTo = -1;

    // Invalidate cache on document changes
    if (typeof doc.on === 'function') {
      doc.on('change', (delta) => {
        const row = delta.start ? delta.start.row : 0;
        if (row <= this._cacheValidTo) {
          this._cacheValidTo = row - 1;
        }
      });
    }
  }

  // ── Public API ─────────────────────────────────────────

  /**
   * Get the correct indentation for a newly created row.
   *
   * @param {number} row - The new row (after Enter press or for reindent)
   * @param {string} state - Ace tokenizer state of the previous line
   * @returns {string} Indentation string
   */
  getIndentForRow(row, state) {
    if (row === 0) return '';

    // Rule 9: Inside multi-line string — preserve indent
    if (state === 'string' || state === 'qstring' || state === 'qqstring') {
      return this._getLineIndent(row - 1);
    }

    const prevRow = row - 1;
    const defaultIndent = this._getLineIndent(prevRow);
    const prevStripped = this._getCode(prevRow);

    // ── Step 1: Determine continuation indent ──
    // If the previous line ends with a binary/infix operator,
    // this is a continuation. RStudio adds one tab of indent.
    // Comma is NOT an operator (it's an argument separator).
    let continuationIndent = '';
    const startedOnOperator = this._endsWithBinaryOp(prevStripped);
    if (startedOnOperator) {
      continuationIndent = this.tab;
    }

    // ── Step 2: Handle current line content (for reindent) ──
    // These checks must come before control flow, because typing {
    // after function() should align the brace, not indent the body.
    const currentLine = this._getLine(row);
    if (currentLine !== undefined) {
      const trimmedCurrent = currentLine.trimStart();

      // Closing bracket: align with matching opener
      if (/^[\}\]\)]/.test(trimmedCurrent)) {
        return this._getIndentForClosingBracket(row) ?? defaultIndent;
      }

      // "else" keyword: align with matching "if" or "}"
      if (/^else\b/.test(trimmedCurrent)) {
        return this._getElseIndent(row) ?? defaultIndent;
      }

      // Open brace { on its own line (Rule 7): align with context.
      // But only when NOT inside brackets — if inside ( or [, the
      // bracket indentation should handle it normally.
      if (/^\{/.test(trimmedCurrent) && !this._findUnclosedBracket(row - 1)) {
        return this._getBraceIndent(row - 1) ?? defaultIndent;
      }
    }

    // ── Step 3: Control flow without braces ──
    // if (cond)      →  next line gets +1 indent
    // for (x in y)   →  next line gets +1 indent
    // function(...)  →  next line gets +1 indent (when no {)
    if (!startedOnOperator && prevStripped.endsWith(')')) {
      const kw = this._getControlFlowKeyword(prevRow);
      if (kw !== null) {
        return kw.indent + this.tab;
      }
    }

    // "repeat" or "else" without braces
    if (!startedOnOperator) {
      const trimmed = prevStripped.trim();
      if (trimmed === 'repeat' || trimmed === 'else') {
        return this._getLineIndent(prevRow) + this.tab;
      }
    }

    // ── Step 4: Walk backward for bracket context ──
    const bracket = this._findUnclosedBracket(prevRow);

    if (bracket) {
      if (bracket.char === '{') {
        // Open brace: indent from brace context + tab + continuation
        const braceIndent = this._getIndentForOpenBrace(bracket);
        return braceIndent + this.tab + continuationIndent;
      }

      // ( or [ — check for vertical alignment
      // RStudio suppresses continuation indent inside control flow
      // argument lists (if, while, for) to avoid double-indenting.
      const inControlFlow = this._isBracketFromControlFlow(bracket);
      const extraIndent = inControlFlow ? '' : continuationIndent;

      if (bracket.hasContentAfter) {
        // Align to first token after bracket
        return ' '.repeat(bracket.alignCol) + extraIndent;
      } else {
        // Nothing after bracket — indent one level
        const bracketIndent = this._getLineIndent(bracket.row);
        return bracketIndent + this.tab + extraIndent;
      }
    }

    // ── Step 5: No enclosing bracket — find statement start ──
    // Walk backward over continuation lines to find where this
    // statement began. Use that line's indent + continuation.
    if (startedOnOperator) {
      const stmtStart = this._findStatementStart(prevRow);
      return this._getLineIndent(stmtStart) + continuationIndent;
    }

    // ── Step 6: Breaking out of a continuation chain ──
    // Previous line doesn't end with operator, but the line before
    // it did — we were in a chain that just ended. Snap back.
    if (prevRow > 0) {
      const ppRow = this._findPreviousCodeRow(prevRow - 1);
      if (ppRow >= 0 && this._endsWithBinaryOp(this._getCode(ppRow))) {
        // We were in a chain. Find where it started and use that indent.
        const stmtStart = this._findStatementStart(prevRow);
        return this._getLineIndent(stmtStart);
      }
    }

    // ── Step 7: Snap back after braceless control flow body ──
    // If prevRow was the single-statement body of a braceless
    // if/for/while/function/repeat/else, snap back to the control
    // flow statement's indent level.
    if (prevRow > 0 && !startedOnOperator) {
      const snapBack = this._getBracelessSnapBack(prevRow);
      if (snapBack !== null) return snapBack;
    }

    return defaultIndent;
  }

  /**
   * Compute correct indentation for a range of rows.
   */
  getIndentForRange(startRow, endRow) {
    const indents = [];
    for (let row = startRow; row <= endRow; row++) {
      try {
        const state = this._getRowState(row);
        indents.push(this.getIndentForRow(row, state));
      } catch (e) {
        indents.push(this._getLineIndent(row));
      }
    }
    return indents;
  }

  /**
   * Dedent for closing bracket ), ], }.
   */
  getDedentForClosingBracket(row) {
    return this._getIndentForClosingBracket(row);
  }

  /**
   * Dedent for open brace { on its own line (Rule 7).
   */
  getDedentForOpenBrace(row) {
    return this._getBraceIndent(row - 1);
  }

  // ── Private: Line access ───────────────────────────────

  _getLine(row) {
    return this.doc.getLine(row) ?? '';
  }

  _getLineIndent(row) {
    const match = this._getLine(row).match(/^(\s*)/);
    return match ? match[1] : '';
  }

  /**
   * Get the code portion of a line (stripped of trailing comment, trimmed end).
   */
  _getCode(row) {
    return this._stripComment(this._getLine(row)).trimEnd();
  }

  /**
   * Find previous row with actual R code (skip blanks and comment-only).
   */
  _findPreviousCodeRow(startRow) {
    for (let row = startRow; row >= 0; row--) {
      if (this._getCode(row).length > 0) return row;
    }
    return -1;
  }

  /**
   * Determine if a row is inside a multi-line string.
   */
  _getRowState(row) {
    if (row === 0) return 'start';
    let inString = false;
    let quoteChar = null;
    for (let r = 0; r < row; r++) {
      const line = this._getLine(r);
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inString) {
          if (ch === '\\') { i++; continue; }
          if (ch === quoteChar) inString = false;
        } else {
          if (ch === '#') break;
          if (ch === '"' || ch === "'") { inString = true; quoteChar = ch; }
        }
      }
    }
    return inString ? 'qstring' : 'start';
  }

  // ── Private: String/comment parsing ────────────────────

  /**
   * Strip trailing # comment from a line. Respects quotes.
   */
  _stripComment(line) {
    let inStr = false;
    let q = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inStr) {
        if (ch === '\\') { i++; continue; }
        if (ch === q) inStr = false;
      } else {
        if (ch === '"' || ch === "'" || ch === '`') { inStr = true; q = ch; }
        else if (ch === '#') return line.substring(0, i);
      }
    }
    return line;
  }

  /**
   * Get ranges of string/backtick literals in a line [start, end).
   */
  _getStringRanges(line) {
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
        break;
      } else {
        i++;
      }
    }
    return ranges;
  }

  _isInString(pos, ranges) {
    for (const [s, e] of ranges) {
      if (pos >= s && pos < e) return true;
    }
    return false;
  }

  // ── Private: Operator detection ────────────────────────

  /**
   * Check if a code line ends with a binary operator.
   *
   * Includes: |>, %>%, +, -, *, /, ^, %%, &, &&, |, ||,
   *   ~, <-, <<-, ->, ->>, :=, ==, !=, <, >, <=, >=
   *
   * Does NOT include comma (it's an argument separator).
   */
  _endsWithBinaryOp(stripped) {
    if (!stripped) return false;
    // Pipe operators
    if (/(\|>|%[a-zA-Z<>!.]*%)\s*$/.test(stripped)) return true;
    // Assignment at EOL
    if (/(<<?\-|->?>)\s*$/.test(stripped)) return true;
    // Arithmetic/logical/comparison/formula
    if (/(\+|\*|\/|\^|%%|%\/%)\s*$/.test(stripped)) return true;
    if (/(&&?|\|\|?)\s*$/.test(stripped)) return true;
    if (/([=!<>]=|:=|[<>])\s*$/.test(stripped)) return true;
    if (/~\s*$/.test(stripped)) return true;
    // Bare = at end (assignment, not == != <= >=)
    if (/[^=!<>]=\s*$/.test(stripped)) return true;
    // Minus: only if it looks like binary (not unary like `x <- -1`)
    // A minus at EOL after an identifier/number/closing bracket is binary
    if (/[\w\)\.]\s*-\s*$/.test(stripped)) return true;
    return false;
  }

  // ── Private: Bracket analysis ──────────────────────────

  /**
   * Walk backward from `row` to find innermost unclosed bracket.
   */
  _findUnclosedBracket(row) {
    const stack = [];
    const matchClose = { ')': '(', ']': '[', '}': '{' };

    for (let r = row; r >= 0; r--) {
      const line = this._getLine(r);
      const code = this._stripComment(line);
      const sRanges = this._getStringRanges(line);

      for (let i = code.length - 1; i >= 0; i--) {
        if (this._isInString(i, sRanges)) continue;
        const ch = code[i];

        if (ch === ')' || ch === ']' || ch === '}') {
          stack.push(ch);
        } else if (ch === '(' || ch === '[' || ch === '{') {
          if (stack.length > 0 && matchClose[stack[stack.length - 1]] === ch) {
            stack.pop();
          } else {
            const after = code.substring(i + 1).trim();
            return {
              row: r,
              col: i,
              char: ch,
              alignCol: after.length > 0 ? i + 1 : -1,
              hasContentAfter: after.length > 0,
            };
          }
        }
      }
    }
    return null;
  }

  /**
   * Get indent for a closing bracket line.
   */
  _getIndentForClosingBracket(row) {
    const bracket = this._getLine(row).trimStart()[0];
    if (!bracket || (bracket !== ')' && bracket !== ']' && bracket !== '}')) {
      return null;
    }
    const info = this._findUnclosedBracket(row - 1);
    if (!info) return null;
    if (info.char === '{') return this._getIndentForOpenBrace(info);
    return this._getLineIndent(info.row);
  }

  /**
   * Get indent for a line with an open { brace.
   * Traces back through ) to find if/for/while/function keyword line.
   */
  _getIndentForOpenBrace(bracketInfo) {
    if (bracketInfo.char !== '{') return this._getLineIndent(bracketInfo.row);

    const line = this._getLine(bracketInfo.row);
    const before = this._stripComment(line.substring(0, bracketInfo.col)).trimEnd();

    if (before.endsWith(')')) {
      const matchRow = this._findMatchingParenRow(bracketInfo.row, before.length);
      if (matchRow !== null) return this._getLineIndent(matchRow);
    }

    return this._getLineIndent(bracketInfo.row);
  }

  /**
   * Find the row where the matching ( lives for a ) at given position.
   */
  _findMatchingParenRow(row, searchUpTo) {
    const stack = [];
    const line = this._getLine(row);
    const sRanges = this._getStringRanges(line);
    const matchClose = { ')': '(', ']': '[', '}': '{' };

    // Find the ) position
    let closeCol = -1;
    for (let i = searchUpTo - 1; i >= 0; i--) {
      if (this._isInString(i, sRanges)) continue;
      if (line[i] === ')') { closeCol = i; break; }
      if (line[i] !== ' ' && line[i] !== '\t') break;
    }
    if (closeCol < 0) return null;

    stack.push(')');

    // Walk backward on same line
    for (let i = closeCol - 1; i >= 0; i--) {
      if (this._isInString(i, sRanges)) continue;
      const ch = line[i];
      if (ch === ')' || ch === ']' || ch === '}') stack.push(ch);
      else if (ch === '(' || ch === '[' || ch === '{') {
        if (ch === matchClose[stack[stack.length - 1]]) {
          stack.pop();
          if (stack.length === 0) return row;
        }
      }
    }

    // Walk previous rows
    for (let r = row - 1; r >= 0; r--) {
      const rLine = this._getLine(r);
      const rCode = this._stripComment(rLine);
      const rRanges = this._getStringRanges(rLine);

      for (let i = rCode.length - 1; i >= 0; i--) {
        if (this._isInString(i, rRanges)) continue;
        const ch = rCode[i];
        if (ch === ')' || ch === ']' || ch === '}') stack.push(ch);
        else if (ch === '(' || ch === '[' || ch === '{') {
          if (ch === matchClose[stack[stack.length - 1]]) {
            stack.pop();
            if (stack.length === 0) return r;
          }
        }
      }
    }
    return null;
  }

  /**
   * Get indent for { on its own line (Rule 7).
   */
  _getBraceIndent(row) {
    if (row < 0) return '';
    const codeRow = this._findPreviousCodeRow(row);
    if (codeRow < 0) return '';

    const code = this._getCode(codeRow);

    if (code.endsWith(')')) {
      const matchRow = this._findMatchingParenRow(codeRow, code.length);
      if (matchRow !== null) return this._getLineIndent(matchRow);
    }

    if (/\b(else|repeat)\s*$/.test(code)) {
      return this._getLineIndent(codeRow);
    }

    return this._getLineIndent(codeRow);
  }

  // ── Private: Control flow ──────────────────────────────

  /**
   * Check if ) at end of line is from if/while/for/function.
   */
  _getControlFlowKeyword(row) {
    const code = this._getCode(row);
    if (!code.endsWith(')')) return null;

    const matchRow = this._findMatchingParenRow(row, code.length);
    if (matchRow === null) return null;

    const keyLine = this._getCode(matchRow);
    if (/\b(if|while|for|function)\s*\(/.test(keyLine)) {
      return { indent: this._getLineIndent(matchRow) };
    }
    return null;
  }

  /**
   * Check if a bracket is from a control flow keyword (if/while/for).
   * Used to suppress continuation indent inside control flow arg lists.
   * Mirrors RStudio's isWithinControlFlowArgList().
   */
  _isBracketFromControlFlow(bracketInfo) {
    if (bracketInfo.char !== '(') return false;
    const line = this._getLine(bracketInfo.row);
    const before = line.substring(0, bracketInfo.col).trimEnd();
    return /\b(if|while|for)\s*$/.test(before);
  }

  // ── Private: Statement start ───────────────────────────

  /**
   * Walk backward from `row` to find where the current statement starts.
   * Skips over bracket-enclosed regions (e.g. ) |> should walk past the
   * entire bracket content to find the real chain start).
   */
  _findStatementStart(row) {
    let current = row;
    while (current > 0) {
      // If this line starts with a closing bracket, skip over the
      // entire bracket block to find context
      const currentCode = this._getCode(current).trimStart();
      if (/^[\)\]\}]/.test(currentCode)) {
        const bracketInfo = this._findUnclosedBracket(current - 1);
        if (bracketInfo) {
          current = bracketInfo.row;
          continue;
        }
      }

      const prevRow = this._findPreviousCodeRow(current - 1);
      if (prevRow < 0) return current;
      if (!this._endsWithBinaryOp(this._getCode(prevRow))) return current;
      current = prevRow;
    }
    return 0;
  }

  // ── Private: Else alignment ────────────────────────────

  /**
   * Find correct indent for "else" on current line.
   */
  _getElseIndent(row) {
    const prevRow = this._findPreviousCodeRow(row - 1);
    if (prevRow < 0) return null;

    const prevTrimmed = this._getLine(prevRow).trimStart();

    // } else — align with the }
    if (prevTrimmed.startsWith('}')) {
      return this._getLineIndent(prevRow);
    }

    // Braceless if: walk back to find matching "if"
    const bodyIndent = this._getLineIndent(prevRow);
    for (let r = prevRow - 1; r >= 0; r--) {
      const code = this._getCode(r);
      if (!code) continue;
      const lineIndent = this._getLineIndent(r);
      if (lineIndent.length < bodyIndent.length) {
        if (/\bif\s*\(/.test(code) || /\bif\s*$/.test(code)) {
          return lineIndent;
        }
        break;
      }
    }
    return null;
  }

  // ── Private: Braceless control flow snap-back ─────────

  /**
   * Check if `row` is the single-statement body of a braceless
   * if/for/while/function/repeat/else. If so, return the indent
   * to snap back to (the control flow statement's indent).
   * Returns null if not a braceless body.
   */
  _getBracelessSnapBack(row) {
    const prevCode = this._getCode(row);
    // If this line starts with { it's not braceless
    if (prevCode.trimStart().startsWith('{')) return null;

    const ppRow = this._findPreviousCodeRow(row - 1);
    if (ppRow < 0) return null;

    const ppCode = this._getCode(ppRow);
    const ppTrimmed = ppCode.trim();

    // repeat / else without braces
    if (ppTrimmed === 'repeat' || ppTrimmed === 'else') {
      return this._getLineIndent(ppRow);
    }

    // if(...) / for(...) / while(...) / function(...) without {
    if (ppCode.endsWith(')')) {
      const kw = this._getControlFlowKeyword(ppRow);
      if (kw !== null) {
        return kw.indent;
      }
    }

    return null;
  }
}
