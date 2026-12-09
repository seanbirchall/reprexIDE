// parser.js — Abstraction layer over mvdan-sh
// This is the ONLY file that references mvdan-sh directly.
// In browser: mvdan-sh loaded via <script> tag, exposes globalThis.sh
// In Node.js: loaded via require()

let syntax, parser

export function initParser() {
  const sh = typeof globalThis !== 'undefined' && globalThis.sh
    ? globalThis.sh
    : require('/lib/js/mvdan-sh.js')
  syntax = sh.syntax
  parser = syntax.NewParser()
}

export function parse(bashCode) {
  if (!parser) initParser()
  return parser.Parse(bashCode, 'input.sh')
}

export function getNodeType(node) {
  if (!syntax) initParser()
  return syntax.NodeType(node)
}

export function walk(node, callback) {
  if (!syntax) initParser()
  return syntax.Walk(node, callback)
}
