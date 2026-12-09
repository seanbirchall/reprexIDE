/**
 * Console Module
 *
 * Handles the xterm.js terminal for R console interaction.
 * Decoupled from WebR - communicates via callbacks.
 */

import { getWebR, isWebRReady, interruptR, executeR } from "./webr-runtime.js";

let terminal = null;
let fitAddon = null;
let currentLine = "";
let commandHistory = [];
let historyIndex = -1;
let awaitingInput = false;
let currentPrompt = "";

/**
 * Initialize the terminal
 */
export function initTerminal(container) {
  if (!container) {
    console.error("Terminal container not provided");
    return;
  }

  // Clean up existing terminal
  if (terminal) {
    try {
      terminal.dispose();
    } catch (e) {
      // Ignore disposal errors
    }
    terminal = null;
    fitAddon = null;
  }

  terminal = new window.Terminal({
    fontFamily: "'Monaco', 'Menlo', 'Ubuntu Mono', monospace",
    fontSize: 12,
    lineHeight: 1.4,
    cursorBlink: true,
    cursorStyle: "block",
    theme: {
      background: "#ffffff",
      foreground: "#333333",
      cursor: "#333333",
      cursorAccent: "#ffffff",
      selectionBackground: "rgba(0, 102, 204, 0.3)",
      black: "#000000",
      red: "#cc0000",
      green: "#009900",
      yellow: "#ff9900",
      blue: "#0066cc",
      magenta: "#cc00cc",
      cyan: "#00cccc",
      white: "#ffffff",
      brightBlack: "#666666",
      brightRed: "#ff0000",
      brightGreen: "#00ff00",
      brightYellow: "#ffff00",
      brightBlue: "#0099ff",
      brightMagenta: "#ff00ff",
      brightCyan: "#00ffff",
      brightWhite: "#ffffff",
    },
    convertEol: true,
    allowProposedApi: true,
  });

  fitAddon = new window.FitAddon.FitAddon();
  terminal.loadAddon(fitAddon);

  terminal.open(container);
  fitAddon.fit();

  // Handle keyboard input
  terminal.onKey(({ key, domEvent }) => {
    const ev = domEvent;
    const printable = !ev.altKey && !ev.ctrlKey && !ev.metaKey;

    // Allow Ctrl+C to interrupt even when not awaiting input
    if (ev.ctrlKey && ev.key === "c") {
      interruptR();
      terminal.write("^C\r\n");
      currentLine = "";
      awaitingInput = false;
      return;
    }

    // Only accept input when R is ready
    if (!awaitingInput) return;

    if (ev.key === "Enter") {
      handleEnter();
    } else if (ev.key === "Backspace") {
      handleBackspace();
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      handleHistoryUp();
    } else if (ev.key === "ArrowDown") {
      ev.preventDefault();
      handleHistoryDown();
    } else if (ev.ctrlKey && ev.key === "l") {
      ev.preventDefault();
      clearTerminal();
    } else if (printable) {
      currentLine += key;
      terminal.write(key);
    }
  });

  // Handle paste
  terminal.onData((data) => {
    if (!awaitingInput) return;

    // Multi-character input is typically a paste
    if (data.length > 1 && !data.startsWith("\x1b")) {
      const cleaned = data
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "")
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
        .replace(/[\u201C\u201D]/g, '"') // Smart double quotes
        .replace(/[\u2018\u2019]/g, "'"); // Smart single quotes

      for (const char of cleaned) {
        if (char === "\n") {
          handleEnter();
        } else if (char >= " ") {
          currentLine += char;
          terminal.write(char);
        }
      }
    }
  });

  return terminal;
}

/**
 * Handle Enter key - submit command
 */
function handleEnter() {
  terminal.write("\r\n");

  const command = currentLine;
  currentLine = "";
  awaitingInput = false;

  // Add to history
  if (command.trim()) {
    if (
      commandHistory.length === 0 ||
      commandHistory[commandHistory.length - 1] !== command
    ) {
      commandHistory.push(command);
    }
    historyIndex = commandHistory.length;
  }

  // Send to WebR
  const webR = getWebR();
  if (webR) {
    webR.writeConsole(command);
  } else {
    appendToConsole("WebR not ready", "error");
  }
}

/**
 * Handle Backspace key
 */
function handleBackspace() {
  if (currentLine.length > 0) {
    currentLine = currentLine.slice(0, -1);
    terminal.write("\b \b");
  }
}

/**
 * Handle Up arrow - history navigation
 */
function handleHistoryUp() {
  if (commandHistory.length === 0) return;

  if (historyIndex > 0) {
    historyIndex--;
    replaceCurrentLine(commandHistory[historyIndex]);
  }
}

/**
 * Handle Down arrow - history navigation
 */
function handleHistoryDown() {
  if (commandHistory.length === 0) return;

  if (historyIndex < commandHistory.length - 1) {
    historyIndex++;
    replaceCurrentLine(commandHistory[historyIndex]);
  } else if (historyIndex === commandHistory.length - 1) {
    historyIndex = commandHistory.length;
    replaceCurrentLine("");
  }
}

/**
 * Replace current line with new text
 */
function replaceCurrentLine(newText) {
  const clearLength = currentLine.length;
  terminal.write(
    "\b".repeat(clearLength) +
      " ".repeat(clearLength) +
      "\b".repeat(clearLength)
  );
  currentLine = newText;
  terminal.write(newText);
}

/**
 * Write a prompt to the terminal
 */
export function writePrompt(prompt) {
  if (!terminal) return;

  // Color the prompt blue
  const coloredPrompt = "\x1b[34m" + prompt + "\x1b[0m";
  terminal.write(coloredPrompt);

  currentPrompt = prompt;
  awaitingInput = true;
}

/**
 * Append text to the console
 */
export function appendToConsole(text, type = "output") {
  if (!terminal) return;

  let colorCode = "";
  const resetCode = "\x1b[0m";

  switch (type) {
    case "input":
      colorCode = "\x1b[34m"; // blue
      break;
    case "output":
      colorCode = "\x1b[0m"; // default
      break;
    case "error":
      colorCode = "\x1b[31m"; // red
      break;
    case "warning":
      colorCode = "\x1b[33m"; // yellow
      break;
    case "success":
      colorCode = "\x1b[32m"; // green
      break;
    case "info":
      colorCode = "\x1b[90m"; // gray
      break;
    default:
      colorCode = "\x1b[0m";
  }

  const lines = text.split("\n");
  lines.forEach((line, index) => {
    if (line) {
      terminal.write(colorCode + line + resetCode);
    }
    if (index < lines.length - 1) {
      terminal.write("\r\n");
    }
  });

  if (text && !text.endsWith("\n")) {
    terminal.write("\r\n");
  }
}

/**
 * Clear the terminal
 */
export function clearTerminal() {
  if (!terminal) return;

  terminal.clear();
  terminal.write("\x1b[2J\x1b[H");

  // Re-show prompt if we were awaiting input
  if (awaitingInput && currentPrompt) {
    writePrompt(currentPrompt);
  }
}

/**
 * Clear the loading message
 */
export function clearLoadingMessage() {
  if (!terminal) return;
  terminal.write("\x1b[2K\r");
}

/**
 * Resize the terminal
 */
export function resizeTerminal(cols, rows) {
  if (fitAddon) {
    fitAddon.fit();
  }
  // If explicit dimensions provided, resize to those
  if (cols && rows && terminal) {
    terminal.resize(cols, rows);
  }
}

/**
 * Get all terminal content
 */
export function getTerminalContent() {
  if (!terminal) return "";

  const buffer = terminal.buffer.active;
  const lines = [];

  for (let i = 0; i < buffer.length; i++) {
    const line = buffer.getLine(i);
    if (line) {
      lines.push(line.translateToString(true));
    }
  }

  // Trim trailing empty lines
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }

  return lines.join("\n");
}

/**
 * Copy terminal content to clipboard
 */
export function copyTerminalContent() {
  const content = getTerminalContent();

  navigator.clipboard.writeText(content).then(
    () => {},
    (err) => console.error("Failed to copy:", err)
  );

  return content;
}

/**
 * Focus the terminal
 */
export function focusTerminal() {
  terminal?.focus();
}

/**
 * Check if awaiting input
 */
export function isAwaitingInput() {
  return awaitingInput;
}

/**
 * Get current prompt
 */
export function getCurrentPrompt() {
  return currentPrompt;
}

/**
 * Get the terminal instance
 */
export function getTerminal() {
  return terminal;
}
