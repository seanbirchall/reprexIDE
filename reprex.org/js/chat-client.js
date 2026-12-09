/**
 * ChatClient (reprex.org)
 *
 * Manages LLM communication via OpenRouter (OpenAI-compatible format),
 * tool execution, and output batching for chat mode.
 *
 * Architecture: globalEnv.bind — zero string escaping
 *
 * Every R-backed tool generator returns { code, bindings } instead of a
 * concatenated R source string. User data (file paths, content, patterns)
 * is passed out-of-band via WebR's environment binding, never embedded in
 * R source code. This eliminates all escaping bugs.
 *
 * Two execution paths:
 *   1. executeFromEditor(code)                     — plain strings (RunR, Skill)
 *   2. executeFromEditorWithBindings(code, bindings) — tool-generated R code
 *
 * Responsibilities:
 * - LLM requests in OpenAI chat completions format
 * - Tool use loop with binding-based execution
 * - Batch management for R code execution
 * - Message history (integrates with Session)
 * - Abort/stop capability
 */

import { executeFromEditor, executeFromEditorWithBindings, getConsoleClient } from "/js/editor_console.js";
import SYSTEM_PROMPT from "/js/chat-system-prompt.js";
import { getSession } from "/js/editor-client.js";

// =============================================================================
// CONFIGURATION
// =============================================================================

function getProxyUrl() {
  const h = window.location.hostname;
  if (h === "localhost" || h === "127.0.0.1") {
    return "http://localhost:8789/api/chat";
  }
  return "/api/chat";
}

// =============================================================================
// TOOL DEFINITIONS (OpenAI function calling format)
// =============================================================================

const TOOLS = [
  {
    type: "function",
    function: {
      name: "RunR",
      description:
        "Execute R code in the WebR environment. Returns stdout, stderr, errors, and descriptions of visual outputs (plots, widgets, tables). Use this for data analysis, visualization, package loading, and any R computation.\n\nIMPORTANT: Code shown only in your response text is invisible to users. Every piece of R code you want users to see or benefit from MUST go through RunR.\n\nDo NOT use RunR when a dedicated tool exists:\n- To read files use Read (not readLines)\n- To write files use Write (not writeLines)\n- To edit files use Edit (not string manipulation)\n- To search for files use Glob (not list.files)\n- To search file contents use Grep (not grep/grepl on files)\n- To list directories use ListFiles (not dir())\n- To inspect the environment use ListRObjects (not ls())\n\nReserve RunR for data analysis, visualization, computation, and package loading.",
      parameters: {
        type: "object",
        properties: {
          code: {
            type: "string",
            description: "R code to execute. Multi-line supported.",
          },
        },
        required: ["code"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "Read",
      description:
        "Reads a file from the virtual file system. Returns the file contents with line numbers.\n\nUsage:\n- Use this instead of readLines() in RunR when you just need to see file contents\n- By default reads up to 2000 lines from the beginning of the file\n- When you already know which part of the file you need, only read that part using offset and limit\n- Can read any text file (R, CSV, JSON, YAML, HTML, etc.)\n- It is okay to read a file that does not exist — an error will be returned\n- You should read a file before editing it with the Edit tool\n- It is always better to speculatively read multiple potentially useful files in parallel\n- If you read a file that exists but has empty contents you will receive a warning",
      parameters: {
        type: "object",
        properties: {
          file_path: {
            type: "string",
            description: "Path to the file to read",
          },
          offset: {
            type: "integer",
            description:
              "Line number to start reading from (1-based). Only provide if the file is too large to read at once.",
          },
          limit: {
            type: "integer",
            description:
              "Maximum number of lines to read. Only provide if the file is too large to read at once.",
          },
        },
        required: ["file_path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "Write",
      description:
        "Writes content to a file in the virtual file system. Creates or overwrites the file.\n\nUsage:\n- This tool will overwrite the existing file if there is one at the provided path.\n- You MUST use the Read tool first before overwriting an existing file.\n- Prefer the Edit tool for modifying existing files — it only sends the diff. Only use Write for new files or complete rewrites.\n- NEVER create documentation files (*.md) or README files unless explicitly requested by the user.\n- Only use emojis if the user explicitly requests it. Avoid writing emojis to files unless asked.",
      parameters: {
        type: "object",
        properties: {
          file_path: {
            type: "string",
            description: "Path to the file to write",
          },
          content: {
            type: "string",
            description: "Content to write to the file",
          },
        },
        required: ["file_path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "Edit",
      description:
        "Performs exact string replacements in files.\n\nUsage:\n- You must use the Read tool at least once before editing a file.\n- When editing text from Read tool output, preserve the exact indentation (tabs/spaces) as shown. Never include line number prefixes in old_string or new_string.\n- ALWAYS prefer editing existing files. NEVER write new files unless explicitly required.\n- The edit will FAIL if old_string is not unique in the file. Provide a larger string with more surrounding context to make it unique, or use replace_all to change every instance.\n- Use replace_all for replacing and renaming strings across the file (e.g. renaming a variable).",
      parameters: {
        type: "object",
        properties: {
          file_path: {
            type: "string",
            description: "Path to the file to edit",
          },
          old_string: {
            type: "string",
            description:
              "Exact text to find and replace (must be unique unless replace_all is true)",
          },
          new_string: {
            type: "string",
            description:
              "Replacement text (must be different from old_string)",
          },
          replace_all: {
            type: "boolean",
            description:
              "Replace all occurrences of old_string, not just the first. Useful for renaming variables or functions across a file. Default: false.",
          },
        },
        required: ["file_path", "old_string", "new_string"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "Glob",
      description:
        "Fast file pattern matching tool that works across the virtual file system.\n\n- Supports glob patterns like \"**/*.R\" or \"data/*.csv\"\n- Returns matching file paths sorted by modification time\n- Use this tool when you need to find files by name patterns\n- For open-ended searches that may require multiple rounds, use the Agent tool instead\n- It is always better to speculatively perform multiple searches in parallel if they are potentially useful",
      parameters: {
        type: "object",
        properties: {
          pattern: {
            type: "string",
            description:
              "Glob pattern to match files (e.g. '*.csv', '/home/**/*.R', 'data/*.json')",
          },
          path: {
            type: "string",
            description:
              "Directory to search in. Defaults to working directory. IMPORTANT: Omit this field to use the default — do NOT pass 'undefined' or 'null'.",
          },
        },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "Grep",
      description:
        "Search file contents for a pattern. A powerful search tool for finding text across files.\n\nUsage:\n- ALWAYS use Grep for content search tasks. Do NOT use RunR with grep/grepl on files.\n- Supports full regex syntax (e.g. \"mean\\\\(.*\\\\)\", \"function\\\\s+\\\\w+\")\n- Filter files with glob parameter (e.g. \"*.R\", \"**/*.csv\") or type parameter (e.g. \"r\", \"js\", \"py\")\n- Output modes: \"content\" shows matching lines with context, \"files_with_matches\" shows file paths only (default), \"count\" shows match counts\n- Use context parameters (-A, -B, -C) to see surrounding lines in content mode\n- For open-ended searches requiring multiple rounds, use the Agent tool instead\n- Multiline matching: by default patterns match within single lines. For cross-line patterns, use multiline: true",
      parameters: {
        type: "object",
        properties: {
          pattern: {
            type: "string",
            description: "Regex pattern to search for in file contents",
          },
          path: {
            type: "string",
            description:
              "File or directory to search in. Defaults to working directory.",
          },
          glob: {
            type: "string",
            description:
              "Glob pattern to filter which files to search (e.g. '*.R', '*.{js,json}')",
          },
          type: {
            type: "string",
            description:
              "File type to search (e.g. 'r', 'js', 'py', 'csv', 'json', 'html', 'md', 'yaml', 'xml', 'sql'). More efficient than glob for standard types.",
          },
          output_mode: {
            type: "string",
            enum: ["content", "files_with_matches", "count"],
            description:
              "Output mode: 'content' shows matching lines (supports context), 'files_with_matches' shows file paths only (default), 'count' shows match counts per file.",
          },
          before_context: {
            type: "integer",
            description:
              "Number of lines to show before each match. Requires output_mode: 'content'. Equivalent to grep -B.",
          },
          after_context: {
            type: "integer",
            description:
              "Number of lines to show after each match. Requires output_mode: 'content'. Equivalent to grep -A.",
          },
          context: {
            type: "integer",
            description:
              "Number of lines to show before AND after each match. Requires output_mode: 'content'. Equivalent to grep -C.",
          },
          case_insensitive: {
            type: "boolean",
            description: "Case insensitive search. Default: false.",
          },
          multiline: {
            type: "boolean",
            description:
              "Enable multiline mode where patterns can span across lines. Default: false.",
          },
          head_limit: {
            type: "integer",
            description:
              "Limit output to first N results. 0 = unlimited (default).",
          },
          offset: {
            type: "integer",
            description:
              "Skip first N results before applying head_limit. Default: 0.",
          },
        },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "ListFiles",
      description:
        "List files and directories with metadata (name, size, type, modified date).\n\nUse this instead of RunR with list.files() or dir() for quick directory browsing. Returns a formatted listing of directory contents.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description:
              "Directory path to list. Defaults to working directory.",
          },
          recursive: {
            type: "boolean",
            description: "List files recursively. Default: false.",
          },
          show_hidden: {
            type: "boolean",
            description: "Include hidden files (dotfiles). Default: false.",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "ListRObjects",
      description:
        "List objects in the current R environment with their types, classes, and dimensions.\n\nUse this to inspect what's currently available in the R session. Shows object names, classes, types, dimensions, and a brief preview. Use instead of running ls() + str() manually.",
      parameters: {
        type: "object",
        properties: {
          envir: {
            type: "string",
            description:
              "R environment to list (e.g. '.GlobalEnv', 'package:stats'). Default: .GlobalEnv.",
          },
          pattern: {
            type: "string",
            description:
              "Optional regex pattern to filter object names (e.g. 'df_' to show only objects starting with df_).",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "Skill",
      description:
        "Execute a skill from the reprex.org skill library. Skills are R packages that provide API clients and specialized functions for specific domains.\n\nSkills are injected by the user via @ mentions in the chat input (e.g. @sec.gov, @census). When you see a skill mention, the user is telling you to load that skill's capabilities.\n\nHow to invoke:\n- skill: \"sec.gov\" — load the SEC data skill\n- skill: \"census\", args: \"acs5\" — load with arguments\n\nImportant:\n- When a skill is mentioned by the user, this is a BLOCKING REQUIREMENT: invoke the Skill tool BEFORE generating any other response\n- NEVER mention a skill without actually calling this tool\n- Do not invoke a skill that is already running\n- If the skill has already been loaded in this conversation turn, follow its instructions directly instead of calling this tool again\n- Skills are fetched from reprex.org/skill/{skill-id} and evaluated as R code",
      parameters: {
        type: "object",
        properties: {
          skill: {
            type: "string",
            description: "Skill name or ID to load from reprex.org/skill/",
          },
          args: {
            type: "string",
            description: "Optional arguments for the skill",
          },
        },
        required: ["skill"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "AskUserQuestion",
      description:
        "Ask the user a question and wait for their response. Use this tool when you need to:\n1. Gather user preferences or requirements\n2. Clarify ambiguous instructions\n3. Get decisions on implementation choices\n4. Offer choices about what direction to take\n\nUsage notes:\n- Users will always be able to select \"Other\" to provide custom text input\n- If you recommend a specific option, make it the first option and add \"(Recommended)\" to the label\n- Use multiSelect: true to allow multiple answers\n- Use preview for visual mockups when presenting UI options",
      parameters: {
        type: "object",
        properties: {
          question: {
            type: "string",
            description: "The question to ask the user",
          },
          options: {
            type: "array",
            items: { type: "string" },
            description: "Optional list of predefined answer choices",
          },
          multiSelect: {
            type: "boolean",
            description:
              "Allow the user to select multiple options. Default: false.",
          },
          preview: {
            type: "string",
            description:
              "Optional HTML fragment for visual preview of options (single-select only). Self-contained HTML with inline styles, no script/style tags. Good for UI mockups, code snippets, or diagrams.",
          },
        },
        required: ["question"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "WebFetch",
      description:
        "Fetch and extract content from a URL. Retrieves the page, converts HTML to readable text, and returns the content.\n\nUsage:\n- The URL must be a fully-formed valid URL\n- HTTP URLs will be automatically upgraded to HTTPS\n- The prompt should describe what information you want to extract\n- This tool is read-only and does not modify any files\n- Results may be truncated if the content is very large (50,000 char limit)\n- Fetches go through the reprex.org Cloudflare proxy\n- When a URL redirects, the tool will inform you of the redirect URL — make a new WebFetch request with the redirect URL\n- Includes a cache for faster responses when repeatedly accessing the same URL",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description:
              "Fully-formed URL to fetch (e.g. 'https://example.com/page')",
          },
          prompt: {
            type: "string",
            description:
              "What information to extract from the page (e.g. 'Get the list of function parameters')",
          },
        },
        required: ["url", "prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "WebSearch",
      description:
        "Search the web for up-to-date information. Returns search results with titles, snippets, and URLs.\n\nUsage:\n- Use for accessing information beyond your knowledge cutoff\n- Use for finding R package documentation, examples, and solutions\n- Domain filtering supported to include or exclude specific sites\n- IMPORTANT: Use the correct year in search queries. When searching for recent information, documentation, or current events, use the current year — not last year.\n\nCRITICAL REQUIREMENT: After answering the user's question using search results, you MUST include a \"Sources:\" section at the end of your response listing all relevant URLs as markdown hyperlinks.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search query",
          },
          allowed_domains: {
            type: "array",
            items: { type: "string" },
            description:
              "Only include results from these domains (e.g. ['cran.r-project.org', 'stackoverflow.com'])",
          },
          blocked_domains: {
            type: "array",
            items: { type: "string" },
            description: "Exclude results from these domains",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "TodoWrite",
      description:
        "Create and manage a structured task list for your current session. Helps track progress, organize complex tasks, and show the user overall progress.\n\nWhen to use:\n- Complex multi-step tasks (3+ steps)\n- Non-trivial tasks requiring careful planning\n- User explicitly requests a task list\n- User provides multiple tasks (numbered or comma-separated)\n- After receiving new instructions — immediately capture as todos\n- When starting a task — mark it in_progress BEFORE beginning\n- After completing a task — mark completed and add any follow-up tasks\n\nWhen NOT to use:\n- Single straightforward task\n- Trivial tasks with <3 steps\n- Purely conversational or informational requests\n\nTask management rules:\n- Exactly ONE task in_progress at any time\n- Mark tasks completed IMMEDIATELY after finishing (don't batch)\n- Remove tasks that are no longer relevant\n- Only mark completed when FULLY accomplished\n- If errors/blockers: keep as in_progress, create new task for the blocker",
      parameters: {
        type: "object",
        properties: {
          todos: {
            type: "array",
            items: {
              type: "object",
              properties: {
                content: {
                  type: "string",
                  description:
                    "Imperative task description (e.g. 'Fix authentication bug', 'Add dark mode toggle')",
                },
                activeForm: {
                  type: "string",
                  description:
                    "Present continuous form shown during execution (e.g. 'Fixing authentication bug', 'Adding dark mode toggle')",
                },
                status: {
                  type: "string",
                  enum: ["pending", "in_progress", "completed"],
                  description:
                    "Task status. Only ONE task may be in_progress at a time.",
                },
              },
              required: ["content", "activeForm", "status"],
            },
            description:
              "Complete list of tasks with their current statuses",
          },
        },
        required: ["todos"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "Agent",
      description:
        "Launch a sub-agent to handle complex, multi-step research or exploration autonomously.\n\nThe Agent tool spawns a sub-agent that can explore files, search content, run R code, and investigate questions independently. It returns its findings back to you for summarization.\n\nUsage notes:\n- Always include a short description (3-5 words) summarizing what the agent will do\n- The agent's result is NOT visible to the user — you must summarize it back to them\n- Provide clear, detailed prompts so the agent can work autonomously\n- The agent has access to: RunR, Read, Glob, Grep, ListFiles, ListRObjects, WebFetch\n- The agent does NOT have access to: Write, Edit, TodoWrite, AskUserQuestion, Agent (no nesting)\n- Clearly tell the agent whether to research only or also run R code\n- The agent's outputs should generally be trusted\n- Use for tasks requiring extensive searching, multi-step investigation, or broad exploration\n- Launch multiple agents in parallel by making multiple Agent tool calls in one response",
      parameters: {
        type: "object",
        properties: {
          description: {
            type: "string",
            description:
              "Short (3-5 word) summary of what the agent will do (e.g. 'Find data loading code', 'Research ggplot themes')",
          },
          prompt: {
            type: "string",
            description:
              "Detailed task description for the agent. Be specific about what to find, investigate, or compute.",
          },
        },
        required: ["description", "prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "EnterPlanMode",
      description:
        "Enter plan mode to explore and design an implementation approach before writing code. Gets user sign-off on your approach before you start, preventing wasted effort.\n\nWhen to use (prefer planning for non-trivial tasks):\n- New feature implementation with decisions to make\n- Multiple valid approaches exist\n- Code modifications affecting existing behavior\n- Architectural decisions (which packages, patterns, data structures)\n- Multi-file changes (>2-3 files)\n- Unclear requirements needing exploration\n\nWhen NOT to use:\n- Single-line or few-line fixes\n- Simple tasks with clear, specific instructions\n- Pure research/exploration (use Agent instead)\n\nThis tool REQUIRES user approval — they must consent to entering plan mode.",
      parameters: {
        type: "object",
        properties: {
          reason: {
            type: "string",
            description:
              "Brief explanation of why planning is needed",
          },
        },
        required: ["reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "ExitPlanMode",
      description:
        "Present your plan for user approval when you've finished planning.\n\nHow this works:\n- You should have outlined your plan in previous messages\n- This tool signals you're done planning and ready for user review\n- The user will approve, reject, or provide feedback\n\nOnly use when:\n- You are currently in plan mode (after EnterPlanMode)\n- Your plan is complete and unambiguous\n- If you have unresolved questions, use AskUserQuestion first, then come back to this",
      parameters: {
        type: "object",
        properties: {
          summary: {
            type: "string",
            description:
              "Brief summary of the plan for the approval dialog (key steps and decisions)",
          },
        },
        required: ["summary"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "SendUserMessage",
      description:
        "Send a structured message to the user with optional attachments and status.\n\nUse for:\n- Proactive notifications (background task finished, blocker found)\n- Messages with file attachments (images, plots, data files)\n- Status-labeled messages for downstream routing\n\nFor normal conversational responses, just write text in your response. Use this tool when you need structured delivery or attachments.",
      parameters: {
        type: "object",
        properties: {
          message: {
            type: "string",
            description: "Markdown-formatted message content",
          },
          attachments: {
            type: "array",
            items: { type: "string" },
            description:
              "File paths for images, plots, logs, or data files to attach",
          },
          status: {
            type: "string",
            enum: ["normal", "proactive"],
            description:
              "'normal' when replying to user's question; 'proactive' when you're initiating. Default: 'normal'.",
          },
        },
        required: ["message"],
      },
    },
  },
];

// =============================================================================
// AGENT SUB-TOOL SET (read-only + computation, no writes or nesting)
// =============================================================================

const AGENT_TOOL_NAMES = new Set([
  "RunR",
  "Read",
  "Glob",
  "Grep",
  "ListFiles",
  "ListRObjects",
  "WebFetch",
]);

let _agentTools = null;
function getAgentTools() {
  if (!_agentTools) {
    _agentTools = TOOLS.filter((t) => AGENT_TOOL_NAMES.has(t.function.name));
  }
  return _agentTools;
}

// =============================================================================
// R CODE GENERATORS — all return { code, bindings }
//
// code:     Static R source with __variable__ placeholders (never user data)
// bindings: { __name__: jsValue } — passed to WebR via globalEnv.bind,
//           completely bypassing the R parser for data
// =============================================================================

function normalizePath(p) {
  return (p || ".").replace(/\\/g, "/");
}

function generateRead(args) {
  const hasOffset = args.offset != null;
  const hasLimit = args.limit != null;

  let code = `if (!file.exists(\`__fp__\`)) stop(paste0("File not found: ", \`__fp__\`))
lines <- readLines(\`__fp__\`, warn = FALSE)`;
  if (hasOffset) code += "\nif (`__offset__` > length(lines)) lines <- character(0) else lines <- lines[`__offset__`:length(lines)]";
  if (hasLimit) code += "\nlines <- head(lines, `__limit__`)";
  code += `\nif (length(lines) == 0) cat("(empty file)") else cat(paste(sprintf("%4d\\t%s", seq_along(lines), lines), collapse = "\\n"))`;

  const bindings = { __fp__: normalizePath(args.file_path) };
  if (hasOffset) bindings.__offset__ = args.offset;
  if (hasLimit) bindings.__limit__ = args.limit;

  return { code, bindings };
}

function generateWrite(args) {
  const fp = normalizePath(args.file_path);

  return {
    code: `dir.create(dirname(\`__fp__\`), recursive = TRUE, showWarnings = FALSE)
writeLines(\`__content__\`, \`__fp__\`)
cat("Written to", \`__fp__\`)`,
    bindings: {
      __fp__: fp,
      __content__: args.content,
    },
  };
}

function generateEdit(args) {
  const fp = normalizePath(args.file_path);

  if (args.replace_all) {
    return {
      code: `if (!file.exists(\`__fp__\`)) stop(paste0("File not found: ", \`__fp__\`))
text <- paste(readLines(\`__fp__\`, warn = FALSE), collapse = "\\n")
if (!grepl(\`__old__\`, text, fixed = TRUE))
  stop("old_string not found in file")
count <- length(gregexpr(\`__old__\`, text, fixed = TRUE)[[1]])
text <- gsub(\`__old__\`, \`__new__\`, text, fixed = TRUE)
writeLines(text, \`__fp__\`)
cat(paste0("Edited ", \`__fp__\`, " (replaced ", count, " occurrences)"))`,
      bindings: { __fp__: fp, __old__: args.old_string, __new__: args.new_string },
    };
  }

  return {
    code: `if (!file.exists(\`__fp__\`)) stop(paste0("File not found: ", \`__fp__\`))
text <- paste(readLines(\`__fp__\`, warn = FALSE), collapse = "\\n")
matches <- gregexpr(\`__old__\`, text, fixed = TRUE)[[1]]
count <- if (matches[1] == -1L) 0L else length(matches)
if (count == 0) stop("old_string not found in file")
if (count > 1) stop(paste0("old_string found ", count, " times - must be unique. Include more surrounding text to identify the exact occurrence. Only use replace_all if you truly want to replace every occurrence."))
text <- sub(\`__old__\`, \`__new__\`, text, fixed = TRUE)
writeLines(text, \`__fp__\`)
cat(paste0("Edited ", \`__fp__\`, " — replaced 1 occurrence"))`,
    bindings: { __fp__: fp, __old__: args.old_string, __new__: args.new_string },
  };
}

function generateGlob(args) {
  const basePath = normalizePath(args.path);
  const pattern = args.pattern;

  if (pattern.includes("**")) {
    // Recursive search: list all files, filter with glob2rx in R.
    // Pass the raw glob string as a binding — let R handle the conversion.
    const fileGlob = pattern.replace(/.*\*\*\/?/, "") || "*";
    return {
      code: `all_files <- list.files(\`__base__\`, recursive = TRUE, full.names = TRUE)
all_files <- all_files[!file.info(all_files)$isdir]
files <- all_files[grepl(glob2rx(\`__pat__\`), basename(all_files))]
files <- sub("^\\\\./", "", files)
if (length(files) == 0) cat("(no matches)") else cat(paste(sort(files), collapse = "\\n"))`,
      bindings: { __base__: basePath, __pat__: fileGlob },
    };
  }

  // Non-recursive: use Sys.glob for direct pattern matching
  return {
    code: `files <- Sys.glob(paste0(\`__base__\`, "/", \`__pat__\`))
files <- sub("^\\\\./", "", files)
if (length(files) == 0) cat("(no matches)") else cat(paste(sort(files), collapse = "\\n"))`,
    bindings: { __base__: basePath, __pat__: pattern },
  };
}

function generateGrep(args) {
  const outputMode = args.output_mode || "files_with_matches";
  const caseInsensitive = args.case_insensitive ? "TRUE" : "FALSE";
  const isMultiline = args.multiline || false;
  const headLimit = args.head_limit || 0;
  const offsetSkip = args.offset || 0;
  const ctxBefore = args.before_context || args.context || 0;
  const ctxAfter = args.after_context || args.context || 0;

  const bindings = {
    __search_path__: normalizePath(args.path),
    __pattern__: args.pattern,
  };

  // File filtering — list all files, filter dirs, normalize paths (strip ./ prefix)
  let fileSetup = "files <- list.files(`__search_path__`, recursive = TRUE, full.names = TRUE)\nfiles <- files[!file.info(files)$isdir]\nfiles <- sub(\"^\\\\./\", \"\", files)";

  if (args.glob) {
    // Pass raw glob string — let R's glob2rx handle conversion
    bindings.__glob__ = args.glob;
    fileSetup += "\nfiles <- files[grepl(glob2rx(`__glob__`), basename(files))]";
  }

  if (args.type) {
    const typeMap = {
      r: "\\.[Rr]$", js: "\\.jsx?$", py: "\\.py$", csv: "\\.csv$",
      json: "\\.json$", html: "\\.html?$", md: "\\.md$", txt: "\\.txt$",
      yaml: "\\.ya?ml$", xml: "\\.xml$", sql: "\\.sql$",
    };
    if (typeMap[args.type]) {
      bindings.__type_re__ = typeMap[args.type];
      fileSetup += "\nfiles <- files[grepl(`__type_re__`, files)]";
    }
  }

  // Core search logic — output_mode / context / multiline are structural
  // choices that change the R code template, not user data, so they stay
  // as JS-side conditionals that shape the static R code.

  let searchBody;

  if (isMultiline) {
    searchBody = `text <- paste(lines, collapse = "\\n")
  if (!grepl(\`__pattern__\`, text, perl = TRUE, ignore.case = ${caseInsensitive})) next
  skip_count <- skip_count + 1L
  if (skip_count <= ${offsetSkip}L) next
  result_count <- result_count + 1L
  if (${headLimit}L > 0 && result_count > ${headLimit}L) { done <- TRUE; break }
  ${outputMode === "files_with_matches"
    ? `results <- c(results, f)`
    : outputMode === "count"
      ? `m <- gregexpr(\`__pattern__\`, text, perl = TRUE, ignore.case = ${caseInsensitive})[[1]]
  cnt <- if (m[1] == -1) 0 else length(m)
  results <- c(results, paste0(f, ":", cnt))`
      : `m <- regexpr(\`__pattern__\`, text, perl = TRUE, ignore.case = ${caseInsensitive})
  start <- max(1, m - 200)
  end <- min(nchar(text), m + attr(m, "match.length") + 200)
  results <- c(results, paste0(f, ": ", substring(text, start, end)))`
  }`;
  } else if (outputMode === "files_with_matches") {
    searchBody = `matches <- grep(\`__pattern__\`, lines, ignore.case = ${caseInsensitive})
  if (length(matches) == 0) next
  skip_count <- skip_count + 1L
  if (skip_count <= ${offsetSkip}L) next
  result_count <- result_count + 1L
  if (${headLimit}L > 0 && result_count > ${headLimit}L) { done <- TRUE; break }
  results <- c(results, f)`;
  } else if (outputMode === "count") {
    searchBody = `matches <- grep(\`__pattern__\`, lines, ignore.case = ${caseInsensitive})
  if (length(matches) == 0) next
  results <- c(results, paste0(f, ":", length(matches)))`;
  } else {
    // content mode with context lines
    searchBody = `matches <- grep(\`__pattern__\`, lines, ignore.case = ${caseInsensitive})
  if (length(matches) == 0) next
  for (m in matches) {
    skip_count <- skip_count + 1L
    if (skip_count <= ${offsetSkip}L) next
    result_count <- result_count + 1L
    if (${headLimit}L > 0 && result_count > ${headLimit}L) { done <- TRUE; break }
    start_line <- max(1L, m - ${ctxBefore}L)
    end_line <- min(length(lines), m + ${ctxAfter}L)
    for (i in start_line:end_line) {
      sep <- if (i == m) ":" else "-"
      results <- c(results, paste0(f, sep, i, sep, lines[i]))
    }
    ${ctxBefore > 0 || ctxAfter > 0 ? `results <- c(results, "--")` : ""}
  }`;
  }

  const code = `${fileSetup}
results <- character(0)
result_count <- 0L
skip_count <- 0L
done <- FALSE
for (f in files) {
  if (done) break
  lines <- tryCatch(readLines(f, warn = FALSE), error = function(e) character(0))
  if (length(lines) == 0) next
  ${searchBody}
}
cat(paste(results, collapse = "\\n"))`;

  return { code, bindings };
}

function generateListFiles(args) {
  const recursive = args.recursive ? "TRUE" : "FALSE";
  const showHidden = args.show_hidden ? "TRUE" : "FALSE";

  return {
    code: `p <- normalizePath(\`__path__\`, mustWork = FALSE)
dirs <- list.dirs(p, full.names = TRUE, recursive = ${recursive})
dirs <- dirs[dirs != p]
files <- list.files(p, all.files = ${showHidden}, recursive = ${recursive}, full.names = TRUE)
files <- files[!file.info(files)$isdir]
items <- sort(c(dirs, files))
if (length(items) == 0) {
  cat("(empty directory)")
} else {
  info <- file.info(items)
  type <- ifelse(info$isdir, "DIR", "FILE")
  size <- ifelse(info$isdir, "", format(info$size, big.mark = ","))
  mtime <- format(info$mtime, "%Y-%m-%d %H:%M")
  display <- basename(items)
  display[info$isdir] <- paste0(display[info$isdir], "/")
  result <- sprintf("%-6s %10s  %16s  %s", type, size, mtime, display)
  cat(paste(result, collapse = "\\n"))
}`,
    bindings: { __path__: normalizePath(args.path) },
  };
}

function generateListRObjects(args) {
  const envir = args.envir || ".GlobalEnv";
  const hasPattern = args.pattern != null;

  let lsCall = `ls(envir = env`;
  if (hasPattern) lsCall += ", pattern = `__pattern__`";
  lsCall += `)`;

  const bindings = {};
  if (hasPattern) bindings.__pattern__ = args.pattern;

  return {
    // envir is an R expression (like .GlobalEnv), not a user string,
    // so it stays in the code template. It's a fixed set of known values.
    code: `env <- ${envir}
objs <- ${lsCall}
if (length(objs) == 0) {
  cat("(no objects found)")
} else {
  info <- lapply(objs, function(nm) {
    obj <- get(nm, envir = env)
    cls <- paste(class(obj), collapse = ", ")
    tp <- typeof(obj)
    dims <- if (!is.null(dim(obj))) paste(dim(obj), collapse = " x ") else paste0("length ", length(obj))
    sz <- format(object.size(obj), units = "auto")
    preview <- tryCatch({
      if (is.data.frame(obj) || is.matrix(obj)) {
        paste0(nrow(obj), " rows, ", ncol(obj), " cols: ", paste(head(names(obj), 5), collapse = ", "))
      } else if (is.list(obj)) {
        paste0(length(obj), " elements: ", paste(head(names(obj), 5), collapse = ", "))
      } else if (is.function(obj)) {
        paste0("function(", paste(head(names(formals(obj)), 5), collapse = ", "), ")")
      } else if (is.atomic(obj) && length(obj) <= 5) {
        paste(head(obj, 5), collapse = ", ")
      } else {
        ""
      }
    }, error = function(e) "")
    data.frame(Name = nm, Class = cls, Type = tp, Dims = dims, Size = sz, Preview = preview, stringsAsFactors = FALSE)
  })
  df <- do.call(rbind, info)
  for (i in seq_len(nrow(df))) {
    cat(sprintf("%-20s %-18s %-10s %-15s %s\\n", df$Name[i], df$Class[i], df$Dims[i], df$Size[i], df$Preview[i]))
  }
}`,
    bindings,
  };
}


// =============================================================================
// TODO STATE MANAGEMENT
// =============================================================================

const todoState = {
  todos: [],
};

function updateTodos(newTodos) {
  todoState.todos = newTodos.map((t) => ({
    content: t.content,
    activeForm: t.activeForm,
    status: t.status,
  }));
  return formatTodoResult();
}

function formatTodoResult() {
  if (todoState.todos.length === 0) return "(No tasks)";
  return todoState.todos
    .map((t) => {
      const icon =
        t.status === "completed"
          ? "[x]"
          : t.status === "in_progress"
            ? "[>]"
            : "[ ]";
      return `${icon} ${t.content}`;
    })
    .join("\n");
}

// =============================================================================
// PLAN MODE STATE
// =============================================================================

const planState = {
  active: false,
  reason: null,
};

// =============================================================================
// CHAT CLIENT
// =============================================================================

export class ChatClient {
  constructor(options = {}) {
    // Configuration
    this.systemPrompt = options.systemPrompt || SYSTEM_PROMPT;
    this.tools = options.tools || TOOLS;
    this.defaultMaxIterations = options.maxIterations || 100;
    this.model = options.model || "";
    this.isSubAgent = options.isSubAgent || false;

    // State
    this.messages = [];
    this.isRunning = false;
    this.abortController = null;
    this.currentMaxIterations = this.defaultMaxIterations;
    this.currentIterations = 0;

    // Batch state (for RunR tool)
    this.currentBatch = null;
    this.batchId = 0;
    this.completedBatches = [];

    // Console client reference (set after init)
    this.consoleClient = null;

    // Original console callbacks (to restore after batch)
    this._originalOnStdout = null;
    this._originalOnStderr = null;
    this._originalOnPlot = null;
    this._originalOnHtml = null;
    this._originalOnView = null;
    this._originalOnPrompt = null;

    // Event handlers
    this.onMessageStart = options.onMessageStart || (() => {});
    this.onMessageChunk = options.onMessageChunk || (() => {});
    this.onMessageComplete = options.onMessageComplete || (() => {});
    this.onToolStart = options.onToolStart || (() => {});
    this.onToolComplete = options.onToolComplete || (() => {});
    this.onBatchStart = options.onBatchStart || (() => {});
    this.onBatchOutput = options.onBatchOutput || (() => {});
    this.onBatchComplete = options.onBatchComplete || (() => {});
    this.onTodoUpdate = options.onTodoUpdate || (() => {});
    this.onPlanModeChange = options.onPlanModeChange || (() => {});
    this.onError =
      options.onError || ((err) => console.error("ChatClient error:", err));
    this.onAbort = options.onAbort || (() => {});
    this.onMaxIterationsReached =
      options.onMaxIterationsReached ||
      ((iterations) => {
        console.warn(`ChatClient: Max iterations (${iterations}) reached`);
      });
  }

  init() {
    this.consoleClient = getConsoleClient();
    if (!this.consoleClient) {
      console.warn("ChatClient: ConsoleClient not available yet");
    }
  }

  // ===========================================================================
  // PUBLIC API
  // ===========================================================================

  async send(userMessage, context = {}) {
    if (this.isRunning) {
      console.warn("ChatClient: Already running");
      return;
    }

    if (!this.consoleClient) {
      this.consoleClient = getConsoleClient();
    }

    this.isRunning = true;
    this.abortController = new AbortController();
    this.currentMaxIterations =
      context.maxIterations || this.defaultMaxIterations;
    this.currentIterations = 0;

    if (context.model) {
      this.model = context.model;
    }

    this.messages.push({ role: "user", content: userMessage });

    try {
      const result = await this._runConversationLoop();
      if (result.hitMaxIterations) {
        this.onMaxIterationsReached(this.currentMaxIterations);
      }
    } catch (error) {
      if (error.name === "AbortError") {
        if (!this._manualStop) this.onAbort();
      } else {
        console.error("ChatClient error:", error);
        this.onError(error);
      }
    } finally {
      this.isRunning = false;
      this.abortController = null;
      this.currentIterations = 0;
      this._manualStop = false;
    }
  }

  stop() {
    this._manualStop = true;
    if (this.abortController) this.abortController.abort();
    this.isRunning = false;
  }

  clearMessages() {
    this.messages = [];
    this.completedBatches = [];
  }

  getBatches() {
    return [...this.completedBatches];
  }

  getMessages() {
    return [...this.messages];
  }

  setMessages(messages) {
    this.messages = [...messages];
  }

  getCurrentIterations() {
    return this.currentIterations;
  }

  getModel() {
    return this.model;
  }

  setModel(model) {
    this.model = model;
  }

  // ===========================================================================
  // CONVERSATION LOOP
  // ===========================================================================

  async _runConversationLoop() {
    let hitMaxIterations = false;

    while (this.currentIterations < this.currentMaxIterations) {
      if (this.abortController?.signal.aborted) break;
      this.currentIterations++;

      const response = await this._callLLM();
      if (this.abortController?.signal.aborted) break;

      const { textContent, toolCalls, stopReason } =
        this._parseResponse(response);

      if (stopReason !== "tool_calls" || toolCalls.length === 0) {
        if (textContent) {
          this.messages.push({
            role: "assistant",
            content: textContent,
            model: this.model,
          });
        }
        break;
      }

      this.messages.push({
        role: "assistant",
        content: textContent || null,
        tool_calls: toolCalls,
        model: this.model,
      });

      const toolResults = await this._executeTools(toolCalls);
      if (this.abortController?.signal.aborted) break;

      for (const result of toolResults) {
        this.messages.push(result);
      }

      if (this.currentIterations >= this.currentMaxIterations) {
        hitMaxIterations = true;
        break;
      }
    }

    return { hitMaxIterations };
  }

  // ===========================================================================
  // LLM COMMUNICATION
  // ===========================================================================

  /**
   * Map HTTP status codes to human-readable error messages.
   * Also attempts to extract detail from the response body (JSON or HTML).
   */
  static _friendlyApiError(status, responseText) {
    // Try to extract a message from JSON error responses
    let detail = "";
    try {
      const json = JSON.parse(responseText);
      detail = json?.error?.message || json?.message || json?.detail || "";
    } catch {
      // Not JSON — check for Cloudflare block page
      if (responseText.includes("Attention Required") || responseText.includes("have been blocked")) {
        detail = "Request blocked by Cloudflare firewall. This may be Bot Fight Mode.";
      }
    }

    const messages = {
      400: "Bad request — the model may not support the requested features.",
      401: "Invalid API key. Check your key in Settings.",
      402: "Insufficient credits. Add funds to your API provider account.",
      403: detail.includes("Cloudflare")
        ? "Blocked by Cloudflare firewall (Bot Fight Mode)."
        : "Access denied. Your API key may lack permission for this model.",
      404: "Model not found. Check the model name in Settings — it may be misspelled or unavailable on your provider.",
      408: "Request timed out. Try again or use a shorter conversation.",
      413: "Conversation too long for this model. Start a new chat or use a model with a larger context window.",
      422: "The request was rejected by the API. A tool call or message may be malformed.",
      429: "Rate limited — too many requests. Wait a moment and try again.",
      500: "The API server had an internal error. Try again shortly.",
      502: "Bad gateway — the API server may be temporarily down.",
      503: "The API is temporarily overloaded. Try again in a few seconds.",
      529: "The API is temporarily overloaded. Try again in a few seconds.",
    };

    const friendly = messages[status] || `Unexpected API error (${status}).`;
    return detail ? `${friendly}\n\n${detail}` : friendly;
  }

  async _callLLM() {
    const url = getProxyUrl();
    const headers = { "Content-Type": "application/json" };
    const fetchOptions = { credentials: "include" };

    const apiMessages = this.messages.map(
      ({ role, content, tool_calls, tool_call_id }) => {
        const m = { role, content };
        if (tool_calls) m.tool_calls = tool_calls;
        if (tool_call_id) m.tool_call_id = tool_call_id;
        return m;
      },
    );

    let systemContent = this.systemPrompt;

    // Inject current project context so the LLM knows where it's working
    const session = getSession();
    if (session?.projectName) {
      systemContent += `\n\n# Project Context\n- Working directory: /home/web_user/${session.projectName}\n- All relative file paths resolve from this directory\n- Files in this directory are visible in the UI sidebar`;
    }

    if (planState.active) {
      systemContent +=
        "\n\n# PLAN MODE ACTIVE\nYou are currently in plan mode. Explore, investigate, and design your approach. When your plan is ready, call ExitPlanMode with a summary. Do NOT write implementation code yet — only explore and plan.";
    }

    const body = {
      model: this.model,
      max_tokens: 8096,
      messages: [{ role: "system", content: systemContent }, ...apiMessages],
      tools: this.tools,
      stream: false,
    };

    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: this.abortController?.signal,
      ...fetchOptions,
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error("LLM API error response:", errorText);
      const err = new Error(ChatClient._friendlyApiError(response.status, errorText));
      err.statusCode = response.status;
      throw err;
    }

    return await response.json();
  }

  _parseResponse(response) {
    const choice = response.choices?.[0];
    if (!choice) throw new Error("No response from model");

    const message = choice.message;
    const textContent = message.content || "";
    const toolCalls = message.tool_calls || [];

    if (textContent) {
      this.onMessageComplete(textContent, "assistant", { model: this.model });
    }

    return { textContent, toolCalls, stopReason: choice.finish_reason };
  }

  // ===========================================================================
  // TOOL EXECUTION DISPATCH
  // ===========================================================================

  async _executeTools(toolCalls) {
    const results = [];

    for (const toolCall of toolCalls) {
      if (this.abortController?.signal.aborted) break;

      const fnName = toolCall.function.name;
      let args;
      try {
        args = JSON.parse(toolCall.function.arguments);
      } catch (e) {
        console.error("Failed to parse tool arguments:", toolCall.function.arguments);
        results.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: "ERROR: Malformed tool call arguments — could not parse JSON.",
        });
        continue;
      }

      this.onToolStart(toolCall.id, fnName, args);

      let result;
      switch (fnName) {
        // --- R tools: plain code string (model-provided code) ---
        case "RunR":
          result = await this._executeR(args.code, toolCall.id, { silent: false });
          break;

        // --- R tools: { code, bindings } (tool-generated, zero escaping) ---
        case "Read":
          result = await this._executeR(generateRead(args), toolCall.id, { silent: true });
          break;
        case "Write":
          result = await this._executeR(generateWrite(args), toolCall.id, { silent: true });
          break;
        case "Edit":
          result = await this._executeR(generateEdit(args), toolCall.id, { silent: true });
          break;
        case "Glob":
          result = await this._executeR(generateGlob(args), toolCall.id, { silent: true });
          break;
        case "Grep":
          result = await this._executeR(generateGrep(args), toolCall.id, { silent: true });
          break;
        case "ListFiles":
          result = await this._executeR(generateListFiles(args), toolCall.id, { silent: true });
          break;
        case "ListRObjects":
          result = await this._executeR(generateListRObjects(args), toolCall.id, { silent: true });
          break;

        // --- Pure JS tools ---
        case "Skill":
          result = await this._executeSkill(args, toolCall.id);
          break;
        case "WebFetch":
          result = await this._executeWebFetch(args, toolCall.id);
          break;
        case "WebSearch":
          result = await this._executeWebSearch(args, toolCall.id);
          break;
        case "AskUserQuestion":
          result = await this._executeAskUser(args, toolCall.id);
          break;
        case "TodoWrite":
          result = this._executeTodoWrite(args, toolCall.id);
          break;
        case "Agent":
          result = await this._executeAgent(args, toolCall.id);
          break;
        case "EnterPlanMode":
          result = await this._executeEnterPlanMode(args, toolCall.id);
          break;
        case "ExitPlanMode":
          result = await this._executeExitPlanMode(args, toolCall.id);
          break;
        case "SendUserMessage":
          result = this._executeSendUserMessage(args, toolCall.id);
          break;

        default:
          console.warn("Unknown tool called:", fnName);
          result = { stdout: "", stderr: "", error: `Unknown tool: ${fnName}`, outputs: [] };
      }

      this.onToolComplete(toolCall.id, result);
      results.push({
        role: "tool",
        tool_call_id: toolCall.id,
        content: this._formatToolResult(result),
      });

      // Yield to the event loop between sequential tool calls.
      // This lets any trailing postMessage events (stdout/stderr) from the
      // just-completed batch drain before we start the next batch.
      await new Promise(resolve => setTimeout(resolve, 0));
    }

    return results;
  }

  _formatToolResult(result) {
    let text = "";
    if (result.stdout) text += result.stdout;
    if (result.stderr) text += (text ? "\n" : "") + "STDERR:\n" + result.stderr;
    if (result.error) text += (text ? "\n" : "") + "ERROR:\n" + result.error;

    if (result.outputs?.length > 0) {
      const descriptions = result.outputs.map((o) => {
        if (o.type === "plot") return `[Plot rendered and displayed to user (${o.width}x${o.height})]`;
        if (o.type === "widget") return "[HTML widget rendered and displayed to user]";
        if (o.type === "data") return `[Data view rendered and displayed to user: ${o.title || "table"}]`;
        return `[Output: ${o.type}]`;
      });
      text += (text ? "\n" : "") + descriptions.join("\n");
    }

    return text || "[Executed successfully, no output]";
  }

  // ===========================================================================
  // JS TOOL HANDLERS
  // ===========================================================================

  async _executeAskUser(args, toolCallId) {
    return new Promise((resolve) => {
      document.dispatchEvent(
        new CustomEvent("chat:askUser", {
          detail: {
            toolCallId,
            question: args.question,
            options: args.options || [],
            multiSelect: args.multiSelect || false,
            preview: args.preview || null,
            signal: this.abortController?.signal,
            resolve: (answer) => {
              resolve({ stdout: answer, stderr: "", error: null, outputs: [] });
            },
          },
        }),
      );
    });
  }

  _executeTodoWrite(args, toolCallId) {
    const result = updateTodos(args.todos);
    document.dispatchEvent(
      new CustomEvent("chat:todoUpdate", {
        detail: { toolCallId, todos: todoState.todos },
      }),
    );
    this.onTodoUpdate(todoState.todos);
    return { stdout: result, stderr: "", error: null, outputs: [] };
  }

  async _executeSkill(args, toolCallId) {
    try {
      const url = `https://reprex.org/skill/${encodeURIComponent(args.skill)}`;
      const resp = await fetch(url);
      if (!resp.ok) {
        return { stdout: "", stderr: "", error: `Skill fetch failed: ${resp.status} ${resp.statusText}`, outputs: [] };
      }
      const skillCode = await resp.text();
      // Skill code is a plain R string — execute via executeFromEditor
      return await this._executeR(skillCode, toolCallId, { silent: true });
    } catch (error) {
      return { stdout: "", stderr: "", error: `Skill error: ${error.message}`, outputs: [] };
    }
  }

  async _executeWebFetch(args, toolCallId) {
    try {
      const proxyUrl = `https://reprex.org/fetch/${encodeURIComponent(args.url)}`;
      const resp = await fetch(proxyUrl);
      if (!resp.ok) {
        return { stdout: "", stderr: "", error: `Fetch failed: ${resp.status} ${resp.statusText}`, outputs: [] };
      }
      const contentType = resp.headers.get("content-type") || "";
      const body = await resp.text();

      let text;
      if (contentType.includes("html")) {
        const doc = new DOMParser().parseFromString(body, "text/html");
        doc.querySelectorAll("script, style").forEach((el) => el.remove());
        text = doc.body?.textContent || "";
        text = text.replace(/\s+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
      } else {
        text = body;
      }

      if (text.length > 50000) {
        text = text.substring(0, 50000) + "\n\n[Content truncated at 50,000 characters]";
      }

      return { stdout: text, stderr: "", error: null, outputs: [] };
    } catch (error) {
      return { stdout: "", stderr: "", error: `WebFetch error: ${error.message}`, outputs: [] };
    }
  }

  async _executeWebSearch(args, toolCallId) {
    try {
      const params = new URLSearchParams({ q: args.query });
      if (args.allowed_domains) params.set("domains", args.allowed_domains.join(","));
      if (args.blocked_domains) params.set("blocked", args.blocked_domains.join(","));

      const searchUrl = `${getProxyUrl().replace(/\/chat$/, "")}/search?${params}`;
      const resp = await fetch(searchUrl, { credentials: "include" });

      if (!resp.ok) {
        return { stdout: "", stderr: "", error: `Search API error: ${resp.status}. Ensure search endpoint is configured.`, outputs: [] };
      }

      const data = await resp.json();
      const results = (data.results || [])
        .map((r, i) => `${i + 1}. **${r.title}**\n   ${r.url}\n   ${r.snippet || ""}`)
        .join("\n\n");

      return { stdout: results || "No results found.", stderr: "", error: null, outputs: [] };
    } catch (error) {
      return { stdout: "", stderr: "", error: `WebSearch failed: ${error.message}`, outputs: [] };
    }
  }

  async _executeAgent(args, toolCallId) {
    const agentSystemPrompt = `You are a research sub-agent. Your task: ${args.description}

You have access to read-only tools for exploring files, data, and the web. Complete the task and report your findings clearly and concisely.

Environment: WebR (R in the browser). Base R + auto-installing packages via library(). VFS for files. HTTP via httr2/curl through proxy.

Be thorough but concise. Return actionable findings.`;

    const subClient = new ChatClient({
      systemPrompt: agentSystemPrompt,
      tools: getAgentTools(),
      maxIterations: 5,
      model: this.model,
      isSubAgent: true,
      onMessageComplete: () => {},
      onToolStart: () => {},
      onToolComplete: () => {},
      onBatchStart: () => {},
      onBatchOutput: () => {},
      onBatchComplete: () => {},
    });

    subClient.consoleClient = this.consoleClient;

    const responses = [];
    subClient.onMessageComplete = (text) => {
      if (text) responses.push(text);
    };

    try {
      await subClient.send(args.prompt);
    } catch (error) {
      return { stdout: "", stderr: "", error: `Agent error: ${error.message}`, outputs: [] };
    }

    const agentResult = responses[responses.length - 1] || "(Agent completed with no output)";
    return { stdout: agentResult, stderr: "", error: null, outputs: [] };
  }

  async _executeEnterPlanMode(args, toolCallId) {
    return new Promise((resolve) => {
      document.dispatchEvent(
        new CustomEvent("chat:enterPlanMode", {
          detail: {
            toolCallId,
            reason: args.reason,
            signal: this.abortController?.signal,
            resolve: (approved) => {
              if (approved) {
                planState.active = true;
                planState.reason = args.reason;
                this.onPlanModeChange(true, args.reason);
                resolve({
                  stdout: "Plan mode entered. Explore the codebase, investigate options, and design your approach. When your plan is ready, call ExitPlanMode with a summary. Do NOT write implementation code yet.",
                  stderr: "", error: null, outputs: [],
                });
              } else {
                resolve({
                  stdout: "User declined plan mode. Proceed directly with implementation or ask for clarification.",
                  stderr: "", error: null, outputs: [],
                });
              }
            },
          },
        }),
      );
    });
  }

  async _executeExitPlanMode(args, toolCallId) {
    return new Promise((resolve) => {
      document.dispatchEvent(
        new CustomEvent("chat:exitPlanMode", {
          detail: {
            toolCallId,
            summary: args.summary,
            signal: this.abortController?.signal,
            resolve: (approved, feedback) => {
              planState.active = false;
              planState.reason = null;
              this.onPlanModeChange(false, null);

              if (approved) {
                resolve({
                  stdout: "Plan approved by user. Proceed with implementation.",
                  stderr: "", error: null, outputs: [],
                });
              } else {
                resolve({
                  stdout: `Plan not approved. User feedback: ${feedback || "No specific feedback provided. Revise your approach."}`,
                  stderr: "", error: null, outputs: [],
                });
              }
            },
          },
        }),
      );
    });
  }

  _executeSendUserMessage(args) {
    // Surface as a system message in the chat UI
    this.onMessageComplete(args.message || "", "system", {
      type: args.status === "error" ? "error"
        : args.status === "warning" ? "warning"
        : args.status === "success" ? "success"
        : "info",
    });
    return { stdout: "Message sent to user.", stderr: "", error: null, outputs: [] };
  }

  // ===========================================================================
  // R EXECUTION ENGINE
  //
  // Two paths:
  //   - Plain string (RunR, Skill) → executeFromEditor(code)
  //   - { code, bindings } (tools) → consoleClient.executeWithBindings()
  //     which posts exec-with-bindings to the iframe. The iframe binds
  //     __var__ inputs to .GlobalEnv via webR.objs.globalEnv.bind(),
  //     evals the code, then rm()s the plumbing.
  // ===========================================================================

  async _executeR(codeOrObj, toolUseId, options = {}) {
    const hasBindings = typeof codeOrObj === "object" && codeOrObj.code;
    const code = hasBindings ? codeOrObj.code : codeOrObj;
    const bindings = hasBindings ? codeOrObj.bindings : null;

    return new Promise((resolve) => {
      this.currentBatch = {
        id: ++this.batchId,
        toolUseId,
        code,
        bindings,
        stdout: [],
        stderr: [],
        outputs: [],
        error: null,
        startTime: Date.now(),
      };

      if (this.consoleClient) {
        this.consoleClient.batchMode = true;
      }

      this.onBatchStart(this.currentBatch);
      this._hookConsoleOutput();

      // Hook exec-started to lock this batch's execId before any stdout arrives.
      // This prevents stale stdout from prior tools being captured.
      const originalOnExecStarted = this.consoleClient.onExecStarted;
      this.consoleClient.onExecStarted = (execId) => {
        if (this.currentBatch) {
          this.currentBatch.execId = execId;
        }
      };

      const originalOnPrompt = this.consoleClient.onPrompt;
      this.consoleClient.onPrompt = async (data) => {
        this.consoleClient.onPrompt = originalOnPrompt;
        this.consoleClient.onExecStarted = originalOnExecStarted;
        this._unhookConsoleOutput();

        if (this.consoleClient) {
          this.consoleClient.batchMode = false;
        }

        const batch = this.currentBatch;
        this.currentBatch = null;
        batch.endTime = Date.now();

        if (!options.silent && !this.isSubAgent) {
          this._sendBatchToOutput(batch);
          this.completedBatches.push(batch);
        }

        this.onBatchComplete(batch);

        // Request session state and wait for it before resolving.
        // This ensures: (1) sidebar updates in real-time per tool call,
        // (2) getSessionState's evalR completes before the next tool's
        //     writeConsole starts, preventing output interleaving.
        try {
          await this.consoleClient.requestSessionState();
        } catch (e) {
          // Non-fatal — don't block tool execution if state fetch fails
        }

        resolve({
          stdout: batch.stdout.join("\n"),
          stderr: batch.stderr.join("\n"),
          error: batch.error,
          outputs: batch.outputs,
        });

        originalOnPrompt?.(data);
      };

      try {
        if (bindings) {
          // Bindings path: data bound to .GlobalEnv via webR.objs.globalEnv.bind(),
          // code evals there, __var__ plumbing cleaned up after — zero escaping.
          // Uses executeFromEditorWithBindings to trigger markPendingSync() so
          // syncAfterRun fires and the sidebar updates with LLM-created files.
          executeFromEditorWithBindings(code, bindings);
        } else {
          // Plain code string (RunR, Skill)
          executeFromEditor(code);
        }
      } catch (error) {
        this.consoleClient.onPrompt = originalOnPrompt;
        this.consoleClient.onExecStarted = originalOnExecStarted;
        this._unhookConsoleOutput();

        if (this.consoleClient) {
          this.consoleClient.batchMode = false;
        }

        this.currentBatch.error = error.message;
        const batch = this.currentBatch;
        this.currentBatch = null;

        if (!options.silent && !this.isSubAgent) {
          this._sendBatchToOutput(batch);
          this.completedBatches.push(batch);
        }
        this.onBatchComplete(batch);

        resolve({ stdout: "", stderr: "", error: error.message });
      }
    });
  }

  _hookConsoleOutput() {
    if (!this.consoleClient) return;

    this._originalOnStdout = this.consoleClient.onStdout;
    this._originalOnStderr = this.consoleClient.onStderr;
    this._originalOnPlot = this.consoleClient.onPlot;
    this._originalOnHtml = this.consoleClient.onHtml;
    this._originalOnView = this.consoleClient.onView;

    this.consoleClient.onStdout = (data, execId) => {
      if (this.currentBatch && execId === this.currentBatch.execId) {
        this.currentBatch.stdout.push(data);
        this.onBatchOutput({ type: "stdout", data });
      }
      this._originalOnStdout?.(data, execId);
    };

    this.consoleClient.onStderr = (data, execId) => {
      if (this.currentBatch && execId === this.currentBatch.execId) {
        this.currentBatch.stderr.push(data);
        this.onBatchOutput({ type: "stderr", data });
      }
      this._originalOnStderr?.(data, execId);
    };

    this.consoleClient.onPlot = (dataUrl, width, height) => {
      if (this.currentBatch) {
        this.currentBatch.outputs.push({ type: "plot", dataUrl, width, height });
        this.onBatchOutput({ type: "plot", dataUrl, width, height });
      }
      this._originalOnPlot?.(dataUrl, width, height);
    };

    this.consoleClient.onHtml = (content) => {
      if (this.currentBatch) {
        this.currentBatch.outputs.push({ type: "widget", html: content });
        this.onBatchOutput({ type: "widget", html: content });
      }
      this._originalOnHtml?.(content);
    };

    this.consoleClient.onView = (data, title) => {
      if (this.currentBatch) {
        this.currentBatch.outputs.push({ type: "data", data, title });
        this.onBatchOutput({ type: "data", data, title });
      }
      this._originalOnView?.(data, title);
    };
  }

  _unhookConsoleOutput() {
    if (!this.consoleClient) return;
    if (this._originalOnStdout) { this.consoleClient.onStdout = this._originalOnStdout; this._originalOnStdout = null; }
    if (this._originalOnStderr) { this.consoleClient.onStderr = this._originalOnStderr; this._originalOnStderr = null; }
    if (this._originalOnPlot) { this.consoleClient.onPlot = this._originalOnPlot; this._originalOnPlot = null; }
    if (this._originalOnHtml) { this.consoleClient.onHtml = this._originalOnHtml; this._originalOnHtml = null; }
    if (this._originalOnView) { this.consoleClient.onView = this._originalOnView; this._originalOnView = null; }
  }

  _sendBatchToOutput(batch) {
    if (!this.consoleClient) return;
    this.consoleClient._routeToOutput({
      type: "batch",
      id: batch.id,
      toolUseId: batch.toolUseId,
      code: batch.code,
      stdout: batch.stdout,
      stderr: batch.stderr,
      outputs: batch.outputs,
      error: batch.error,
      duration: batch.endTime - batch.startTime,
    });
  }
}

// =============================================================================
// SINGLETON
// =============================================================================

let chatClientInstance = null;

export function getChatClient() {
  return chatClientInstance;
}

export function initChatClient(options = {}) {
  if (chatClientInstance) {
    console.warn("ChatClient already initialized");
    return chatClientInstance;
  }
  chatClientInstance = new ChatClient(options);
  chatClientInstance.init();
  return chatClientInstance;
}

export function destroyChatClient() {
  if (chatClientInstance) {
    chatClientInstance.stop();
    chatClientInstance = null;
  }
}

export { TOOLS, todoState, planState };
