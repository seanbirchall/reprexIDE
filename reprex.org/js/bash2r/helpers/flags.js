// flags.js — Unified flag/option parser for bash command arguments
// Replaces ad-hoc flag parsing in every command translator

import { wordToString } from './quoting.js'

/**
 * Parse bash-style flags from an argument list.
 *
 * @param {Array} args - mvdan-sh Word nodes
 * @param {Object} spec - Flag specification:
 *   { flagName: { type: 'boolean' } }
 *   { flagName: { type: 'value', default: 10 } }
 *   { flagName: { type: 'value', default: 10, aliases: ['--lines'] } }
 *
 * Short flags: -n, -r, -v  (single char)
 * Long flags:  --lines, --reverse
 * Combined:    -rf (expands to -r -f if both are boolean)
 * Value flags: -n 10, -n10, --lines=10, --lines 10
 *
 * @returns {{ flags: Object, positional: string[], raw: Word[] }}
 */
export function parseFlags(args, spec) {
  const strs = args.map(wordToString)
  const flags = {}
  const positional = []
  const rawPositional = []

  // Initialize defaults
  for (const [name, s] of Object.entries(spec)) {
    if (s.type === 'boolean') flags[name] = false
    else if ('default' in s) flags[name] = s.default
    else flags[name] = null
  }

  // Build lookup: flag string → spec entry name
  const lookup = {}
  for (const [name, s] of Object.entries(spec)) {
    lookup[`-${name}`] = name
    if (name.length > 1) lookup[`--${name}`] = name
    if (s.aliases) {
      for (const a of s.aliases) lookup[a] = name
    }
  }

  for (let i = 0; i < strs.length; i++) {
    const arg = strs[i]

    if (arg === '--') {
      // Everything after -- is positional
      for (let j = i + 1; j < strs.length; j++) {
        positional.push(strs[j])
        rawPositional.push(args[j])
      }
      break
    }

    // --long=value
    if (arg.startsWith('--') && arg.includes('=')) {
      const eqIdx = arg.indexOf('=')
      const flagStr = arg.slice(0, eqIdx)
      const value = arg.slice(eqIdx + 1)
      const name = lookup[flagStr]
      if (name) {
        flags[name] = value
        continue
      }
    }

    // --long or --long value
    if (arg.startsWith('--')) {
      const name = lookup[arg]
      if (name) {
        const s = spec[name]
        if (s.type === 'boolean') {
          flags[name] = true
        } else if (i + 1 < strs.length) {
          flags[name] = strs[++i]
        }
        continue
      }
    }

    // -X (single short flag) or -Xvalue or combined -rf
    if (arg.startsWith('-') && arg.length > 1 && !arg.startsWith('--')) {
      // Check if the whole thing is a known flag
      const wholeMatch = lookup[arg]
      if (wholeMatch) {
        const s = spec[wholeMatch]
        if (s.type === 'boolean') {
          flags[wholeMatch] = true
        } else if (i + 1 < strs.length) {
          flags[wholeMatch] = strs[++i]
        }
        continue
      }

      // Try to expand combined flags: -rf → -r -f
      // Or -n10 → -n 10
      let consumed = false
      for (let c = 1; c < arg.length; c++) {
        const charFlag = `-${arg[c]}`
        const name = lookup[charFlag]
        if (name) {
          const s = spec[name]
          if (s.type === 'boolean') {
            flags[name] = true
            consumed = true
          } else {
            // Rest of string is the value: -n10 → n=10
            const rest = arg.slice(c + 1)
            if (rest) {
              flags[name] = rest
            } else if (i + 1 < strs.length) {
              flags[name] = strs[++i]
            }
            consumed = true
            break
          }
        } else {
          // Unknown flag char — treat whole arg as positional
          consumed = false
          break
        }
      }
      if (consumed) continue
    }

    // Positional argument
    positional.push(arg)
    rawPositional.push(args[i])
  }

  return { flags, positional, raw: rawPositional }
}
