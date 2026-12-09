# Test Suite Tracker — reprex.org

## Overview
All tests run with Node.js (`node test-<name>.mjs`).
No test framework required — each file has a built-in harness.

**Last run: 587 passed, 0 failed across 11 test files.**

## Run All Tests
```bash
node test/run-all.mjs
```

---

## Test Files

| File | Tests For | Status |
|------|-----------|--------|
| File | Tests For | Count | Status |
|------|-----------|-------|--------|
| `test-completions.mjs` | `r-completions.js` — context detection, function call finding, static completions | 37 | Done |
| `test-indent.mjs` | `r-indent-engine.js` — indent rules + edge cases (strings, comments, deep nesting, braceless control flow) | 75 | Done |
| `test-utils.mjs` | `utils.js` — escapeAttr, sanitizeNodeText, Project store, buildTree, getIconForFile, getChildrenByPath | 64 | Done |
| `test-paste-reformat.mjs` | `paste-reformat.js` — paste indentation reformatting + edge cases (tabs, deep context, clamping) | 16 | Done |
| `test-completion-bridge.mjs` | `completion-bridge.js` — caching, filtering, scoring, data extraction | 49 | Done |
| `test-arg-hint.mjs` | `arg-hint.js` — HTML escape, render logic | 22 | Done |
| `test-session.mjs` | `editor-client.js` — Session class + edge cases (Unicode, 100-file stress, malformed JSON, re-init) | 88 | Done |
| `test-sidebar-helpers.mjs` | `editor_sidebar.js` — parseNodes, findNodeAbove, findParentId, siblingHasName, uniqueName, buildTree, collectFileContents, comment prefix/suffix | 66 | Done |
| `test-chat-messages.mjs` | `chat_main_messages.js` — formatModelName, parseMessageContent, formatText + edge cases | 67 | Done |
| `test-chat-input.mjs` | `chat_main_input.js` — formatCost, DATABASE_REGISTRY validation | 31 | Done |
| `test-console-client.mjs` | `console-client.js` — mode management, message routing + edge cases (destroy, ordering, recovery) | 72 | Done |
| `run-all.mjs` | Test runner — runs all tests and reports summary | — | Done |

---

## Core Architecture

### Pure Logic (no DOM, fully testable in Node)
- `r-indent-engine.js` — R indent engine (bracket walking, operator continuation, control flow)
- `r-completions.js` — Completion context detection, function call parsing, static dictionaries
- `paste-reformat.js` — Paste reindentation algorithm
- `completion-bridge.js` — Completion caching/filtering/scoring

### Minimal DOM needed (testable with mocks)
- `utils.js` — Project store (pure objects), escapeAttr (pure string), escapeHtml (needs document)
- `editor-client.js` — Session class (pure data, sidebar interaction needs mock)
- `arg-hint.js` — ArgumentHintManager (editor interaction needs mocks)
- `editor_sidebar.js` — Helper functions (parseNodes, findNodeAbove, tree building)
- `chat_main_messages.js` — Message formatting, markdown parsing
- `chat_main_input.js` — Cost formatting, database registry

### Heavy DOM/Browser (not unit-testable without full browser)
- `header.js` — w2ui layout + DOM event wiring
- `editor_edit.js` — Ace editor integration
- `editor_console.js` — Console layout + iframe management
- `popups.js` — w2popup modals
- `chat-client.js` — Fetch + tool execution loop (needs integration test)
- `console-client.js` — postMessage iframe communication (constructor/mode/routing testable with mocks)
- `editor_view*.js` / `viewer_*.js` / `chat_main.js` / `sidebar_chat.js` — w2ui layouts

---

## Dependencies Between Files

```
r-indent-engine.js (standalone)
  <- paste-reformat.js (uses RIndentEngine)
  <- editor_edit.js (uses RIndentEngine)

r-completions.js (standalone)
  <- completion-bridge.js (uses context detection indirectly)
  <- arg-hint.js (imports findEnclosingFunctionCallML)
  <- editor_edit.js (imports STATIC_COMPLETIONS, createRCompleter)

utils.js (standalone)
  <- editor_sidebar.js, editor-client.js, popups.js, chat_main_*.js

console-client.js (standalone)
  <- editor_console.js (wraps ConsoleClient)
  <- completion-bridge.js (uses ConsoleClient for R calls)

editor-client.js (Session class)
  <- editor_console.js, popups.js

chat-client.js
  <- editor_console.js (executeFromEditor)
  <- chat_main_input.js, chat_main_messages.js
```

---

## Known Bugs Found By Tests

| Module | Bug | Severity |
|--------|-----|----------|
| `r-indent-engine.js` | `_getBracelessSnapBack()` only recurses one level — nested braceless control flow (e.g. `for`/`if` without braces) snaps back to the outer body indent instead of all the way to the base | Low — rare R pattern |
