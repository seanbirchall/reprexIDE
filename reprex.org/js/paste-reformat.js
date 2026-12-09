// ============================================================
// Paste Reformatter
//
// When code is pasted into the editor, adjust indentation
// to match the insertion context. Uses the indent engine —
// NOT a code formatter. Only changes leading whitespace.
//
// Algorithm (from spec):
//   1. Capture the paste event
//   2. Let contextIndent = what the first pasted line SHOULD be
//   3. Let pasteBaseIndent = leading whitespace of the first pasted line
//   4. Let delta = contextIndent - pasteBaseIndent
//   5. For each pasted line:
//      a. Compute relative indent from the first pasted line
//      b. Apply: newIndent = relativeIndent + delta
//   6. Replace the pasted text with the reindented version
//
// Reference:
//   rstudio/src/gwt/src/org/rstudio/studio/client/workbench/
//     views/source/editors/text/AceEditorWidget.java
// ============================================================

export class PasteReformatter {
  /**
   * @param {RIndentEngine} indentEngine
   */
  constructor(indentEngine) {
    this.engine = indentEngine;
  }

  /**
   * Reformat pasted text to match the insertion context.
   *
   * @param {string} text - The pasted text
   * @param {number} row - Insertion row
   * @param {number} col - Insertion column
   * @returns {string} Reformatted text
   */
  reformat(text, row, col) {
    const lines = text.split('\n');

    // Single line paste — no reformatting needed
    if (lines.length <= 1) return text;

    // Find the first non-blank pasted line
    const firstNonBlankIdx = lines.findIndex(l => l.trim().length > 0);
    if (firstNonBlankIdx < 0) return text; // all blank

    // Get what the indentation SHOULD be at the insertion point
    const targetIndent = this.engine.getIndentForRow(row, 'start');
    const targetLen = targetIndent.length;

    // Get the base indent of the pasted code (first non-blank line)
    const pasteBaseIndent = this._getIndent(lines[firstNonBlankIdx]);
    const baseLen = pasteBaseIndent.length;

    const result = lines.map((line) => {
      // Preserve blank lines
      if (line.trim().length === 0) return '';

      const currentIndent = this._getIndent(line);
      const content = line.trimStart();

      // Maintain relative indent structure, shifted by delta
      const relativeIndent = currentIndent.length - baseLen;
      const newIndentLen = Math.max(0, targetLen + relativeIndent);

      return ' '.repeat(newIndentLen) + content;
    });

    return result.join('\n');
  }

  _getIndent(line) {
    const match = line.match(/^(\s*)/);
    return match ? match[1] : '';
  }
}
