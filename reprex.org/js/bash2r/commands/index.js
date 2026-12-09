// commands/index.js — Command registry
// Merges all command maps into a single lookup

import { fileOpsCommands } from './file-ops.js'
import { textCommands } from './text.js'
import { dataCommands } from './data.js'
import { networkCommands } from './network.js'
import { systemCommands } from './system.js'

export const COMMANDS = {
  ...fileOpsCommands,
  ...textCommands,
  ...dataCommands,
  ...networkCommands,
  ...systemCommands,
}

/**
 * Check if a command is known (has a translator).
 */
export function isKnownCommand(name) {
  return name in COMMANDS
}

/**
 * Get the translator function for a command.
 */
export function getCommandTranslator(name) {
  return COMMANDS[name] || null
}
