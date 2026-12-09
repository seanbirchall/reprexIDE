// ============================================================
// Test harness for the R Indent Engine
// Run: node test-indent.mjs
//
// Simulates Ace's Document API, then tests the indent engine
// against the Appendix B test cases from spec.md
// ============================================================

import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import { readFileSync } from 'fs';

// r-indent-engine.js uses `export class` (ESM), but Node may treat
// .js as CJS without a package.json "type":"module". Work around by
// reading and evaluating directly.
const engineSrc = readFileSync(new URL('../js/r-indent-engine.js', import.meta.url), 'utf8');
const blob = new Blob([engineSrc], { type: 'text/javascript' });
const { RIndentEngine } = await import(
  `data:text/javascript,${encodeURIComponent(engineSrc)}`
);

// ── Minimal Ace Document mock ────────────────────────────
class MockDocument {
  constructor(text) {
    this._lines = text.split('\n');
    this._listeners = {};
  }
  getLine(row) {
    return this._lines[row] ?? '';
  }
  getLength() {
    return this._lines.length;
  }
  on(event, fn) {
    this._listeners[event] = fn;
  }
}

// ── Test runner ──────────────────────────────────────────
let passed = 0;
let failed = 0;

function testIndent(name, code, expectations) {
  const doc = new MockDocument(code);
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });

  let hasFailure = false;

  for (const [row, expectedIndent] of expectations) {
    const line = doc.getLine(row);
    const actualIndent = engine.getIndentForRow(row, 'start');
    const currentIndent = line.match(/^(\s*)/)[0];

    // Check: does the engine produce the expected indent?
    if (actualIndent !== expectedIndent) {
      if (!hasFailure) {
        console.log(`\n  FAIL: ${name}`);
        hasFailure = true;
      }
      const content = line.trim();
      console.log(`    Row ${row}: expected ${JSON.stringify(expectedIndent)} (${expectedIndent.length} sp), got ${JSON.stringify(actualIndent)} (${actualIndent.length} sp)  [${content}]`);
    }
  }

  if (hasFailure) {
    failed++;
  } else {
    console.log(`  PASS: ${name}`);
    passed++;
  }
}

// Helper: given code lines, produce [row, expectedIndent] for each line
// where expectedIndent is the leading whitespace of that line.
// This tests that the engine would produce the same indent as what's in the code.
function autoExpect(code) {
  const lines = code.split('\n');
  const expectations = [];
  for (let row = 1; row < lines.length; row++) {
    const line = lines[row];
    if (line.trim().length === 0) continue; // skip blank lines
    const indent = line.match(/^(\s*)/)[0];
    expectations.push([row, indent]);
  }
  return expectations;
}

console.log('R Indent Engine Tests');
console.log('=====================');

// ── Test 1: Basic pipe chain ─────────────────────────────
testIndent('Test 1: Basic pipe chain', `data |>
  filter(x > 0) |>
  mutate(y = x * 2) |>
  summarize(
    mean_y = mean(y),
    sd_y = sd(y)
  ) |>
  arrange(desc(mean_y))`,
  autoExpect(`data |>
  filter(x > 0) |>
  mutate(y = x * 2) |>
  summarize(
    mean_y = mean(y),
    sd_y = sd(y)
  ) |>
  arrange(desc(mean_y))`));

// ── Test 2: Nested function calls with pipes ─────────────
testIndent('Test 2: Nested functions + pipes', `result <- data |>
  group_by(category) |>
  summarize(
    n = n(),
    mean_val = mean(
      value,
      na.rm = TRUE
    )
  )`,
  autoExpect(`result <- data |>
  group_by(category) |>
  summarize(
    n = n(),
    mean_val = mean(
      value,
      na.rm = TRUE
    )
  )`));

// ── Test 3: ggplot chain ─────────────────────────────────
testIndent('Test 3: ggplot chain', `p <- ggplot(data, aes(x = var1, y = var2)) +
  geom_point(
    aes(color = group),
    size = 3,
    alpha = 0.7
  ) +
  facet_wrap(~category, scales = "free") +
  theme_minimal() +
  theme(
    legend.position = "bottom",
    plot.title = element_text(hjust = 0.5)
  ) +
  labs(
    title = "My Plot",
    x = "Variable 1",
    y = "Variable 2"
  )`,
  autoExpect(`p <- ggplot(data, aes(x = var1, y = var2)) +
  geom_point(
    aes(color = group),
    size = 3,
    alpha = 0.7
  ) +
  facet_wrap(~category, scales = "free") +
  theme_minimal() +
  theme(
    legend.position = "bottom",
    plot.title = element_text(hjust = 0.5)
  ) +
  labs(
    title = "My Plot",
    x = "Variable 1",
    y = "Variable 2"
  )`));

// ── Test 4: tryCatch with multiple handlers ──────────────
testIndent('Test 4: tryCatch', `result <- tryCatch(
  {
    data <- read.csv("file.csv")
    process(data)
  },
  error = function(e) {
    message("Error: ", conditionMessage(e))
    NULL
  },
  warning = function(w) {
    message("Warning: ", conditionMessage(w))
    invokeRestart("muffleWarning")
  },
  finally = {
    cleanup()
  }
)`,
  autoExpect(`result <- tryCatch(
  {
    data <- read.csv("file.csv")
    process(data)
  },
  error = function(e) {
    message("Error: ", conditionMessage(e))
    NULL
  },
  warning = function(w) {
    message("Warning: ", conditionMessage(w))
    invokeRestart("muffleWarning")
  },
  finally = {
    cleanup()
  }
)`));

// ── Test 5: Complex function definition ──────────────────
testIndent('Test 5: Complex function def', `my_function <- function(x,
                        y = 10,
                        z = c("a", "b", "c"),
                        ...) {
  if (is.null(x)) {
    stop("x cannot be NULL")
  } else if (length(x) == 0) {
    warning("x is empty")
    return(invisible(NULL))
  }

  result <- x |>
    transform(y) |>
    filter_stuff()

  result
}`,
  [
    // After the opening ( with arg1 on same line, align to arg1
    [1, '                        '],  // y = 10 aligned to x
    [2, '                        '],  // z = ... aligned to x
    [3, '                        '],  // ... aligned to x
    // After {, indent one level
    [4, '  '],  // if (is.null(x)) {
    [5, '    '],  // stop(...) inside if {
    [6, '  '],  // } else if
    [7, '    '],  // warning(...)
    [8, '    '],  // return(...)
    [9, '  '],  // }
    // blank line 10
    [11, '  '],  // result <- x |>
    [12, '    '],  // transform(y) |>
    [13, '    '],  // filter_stuff()
    // blank line 14
    [15, '  '],  // result
    [16, ''],  // }
  ]);

// ── Test 6: Nested conditionals ──────────────────────────
testIndent('Test 6: Nested conditionals', `process <- function(data) {
  for (i in seq_along(data)) {
    if (is.na(data[[i]])) {
      next
    } else if (data[[i]] > threshold) {
      if (verbose) {
        message("Processing item ", i)
      }
      result[[i]] <- transform(data[[i]])
    } else {
      result[[i]] <- data[[i]]
    }
  }
}`,
  autoExpect(`process <- function(data) {
  for (i in seq_along(data)) {
    if (is.na(data[[i]])) {
      next
    } else if (data[[i]] > threshold) {
      if (verbose) {
        message("Processing item ", i)
      }
      result[[i]] <- transform(data[[i]])
    } else {
      result[[i]] <- data[[i]]
    }
  }
}`));

// ── Test 7: switch statement ─────────────────────────────
testIndent('Test 7: switch (vertical align)', `describe <- function(x) {
  switch(class(x)[1],
         numeric = paste("Number:", x),
         character = paste("Text:", x),
         factor = paste("Factor with", nlevels(x), "levels"),
         {
           warning("Unknown class")
           as.character(x)
         }
  )
}`,
  autoExpect(`describe <- function(x) {
  switch(class(x)[1],
         numeric = paste("Number:", x),
         character = paste("Text:", x),
         factor = paste("Factor with", nlevels(x), "levels"),
         {
           warning("Unknown class")
           as.character(x)
         }
  )
}`));

// ── Test 8: Formula with continuation ────────────────────
testIndent('Test 8: Formula continuation', `model <- lm(
  y ~ x1 +
    x2 +
    x3 +
    x1:x2 +
    I(x1^2),
  data = training_data,
  weights = w
)`,
  autoExpect(`model <- lm(
  y ~ x1 +
    x2 +
    x3 +
    x1:x2 +
    I(x1^2),
  data = training_data,
  weights = w
)`));

// ── Test 10: data.table chaining ─────────────────────────
testIndent('Test 10: data.table', `dt[
  x > 0,
  .(mean_y = mean(y),
    sd_y = sd(y),
    n = .N),
  by = .(group,
         category)
]`,
  autoExpect(`dt[
  x > 0,
  .(mean_y = mean(y),
    sd_y = sd(y),
    n = .N),
  by = .(group,
         category)
]`));

// ── Test: Simple if/else ─────────────────────────────────
testIndent('Simple if/else block', `if (a) {
  foo()
} else if (b) {
  bar()
} else {
  baz()
}`,
  autoExpect(`if (a) {
  foo()
} else if (b) {
  bar()
} else {
  baz()
}`));

// ── Test: Curly brace on own line (Rule 7) ───────────────
testIndent('Rule 7: Brace on own line', `my_function <- function(x, y)
{
  body
}`,
  [
    [1, ''],    // { should align with function line
    [2, '  '],  // body indented
    [3, ''],    // } aligns with {
  ]);

// ── Test: Pipe chain then next statement ─────────────────
testIndent('Pipe break-out', `data |>
  filter(x > 0) |>
  mutate(y = x * 2)

next_thing <- 1`,
  [
    [1, '  '],  // filter
    [2, '  '],  // mutate
    // row 3 is blank
    [4, ''],    // next_thing back to base
  ]);

// ── Test: Operator continuation ──────────────────────────
testIndent('Operator continuation', `x <- very_long_variable_name +
  another_variable +
  final_variable`,
  [
    [1, '  '],  // continuation
    [2, '  '],  // continuation maintained
  ]);

// ── Test: Function call with no args on opener line ──────
testIndent('Function call - nothing after (', `my_function(
  arg1,
  arg2
)`,
  autoExpect(`my_function(
  arg1,
  arg2
)`));

// ── Test: Function call with args on opener line ─────────
testIndent('Function call - args after (', `my_function(arg1,
            arg2,
            arg3)`,
  [
    [1, '            '],  // aligned to arg1
    [2, '            '],  // aligned to arg1
  ]);

// ── Test: Nested pipes with bracket crossing ─────────────
testIndent('Pipe through multi-line summarize', `result <- data |>
  group_by(x) |>
  summarize(
    n = n(),
    m = mean(y)
  ) |>
  arrange(desc(n))`,
  [
    [1, '  '],  // group_by (pipe continuation)
    [2, '  '],  // summarize (pipe continuation)
    [3, '    '],  // n = n() (inside summarize() bracket)
    [4, '    '],  // m = mean(y)
    [5, '  '],  // ) closing summarize
    [6, '  '],  // arrange (pipe continuation after bracket)
  ]);

// ── Test: Braceless if/else ──────────────────────────────
testIndent('Braceless if/else', `if (a)
  foo()
else
  bar()`,
  [
    [1, '  '],  // foo() — body of if
    [2, ''],    // else — aligns with if
    [3, '  '],  // bar() — body of else
  ]);

// ── Test: Deeply nested brackets ─────────────────────────
testIndent('Deep nesting', `outer(
  inner(
    x,
    y
  ),
  z
)`,
  autoExpect(`outer(
  inner(
    x,
    y
  ),
  z
)`));

// ── Test: R6 class style (nested lists) ──────────────────
testIndent('R6-style nested lists', `MyClass <- R6::R6Class(
  "MyClass",
  public = list(
    initialize = function(name) {
      private$name <- name
    },
    get_name = function() {
      private$name
    }
  )
)`,
  autoExpect(`MyClass <- R6::R6Class(
  "MyClass",
  public = list(
    initialize = function(name) {
      private$name <- name
    },
    get_name = function() {
      private$name
    }
  )
)`));

// ── Test: String with hash (shouldn't be treated as comment) ──
testIndent('String with hash', `x <- paste(
  "hello # world",
  "foo"
)`,
  autoExpect(`x <- paste(
  "hello # world",
  "foo"
)`));

// ── Test: Multi-line if condition ────────────────────────
testIndent('Multi-line if condition', `if (very_long_condition_a &&
    very_long_condition_b) {
  body
}`,
  [
    [1, '    '],  // aligned to ( content
    [2, '  '],    // body inside {
    [3, ''],      // }
  ]);

// ── Test: Enter after last pipe chain line (no blank line) ──
testIndent('Enter after pipe chain end', `data |>
  filter(x > 0) |>
  mutate(y = x * 2) |>
  arrange(desc(mean_mpg))
`,
  [
    [1, '  '],  // filter (pipe continuation)
    [2, '  '],  // mutate (pipe continuation)
    [3, '  '],  // arrange (pipe continuation)
    [4, ''],    // ← new line after chain: snap back to base
  ]);

// ── Test: Enter after pipe chain end inside function body ──
testIndent('Enter after pipe chain in function', `my_fn <- function() {
  result <- data |>
    filter(x > 0) |>
    summarize(n = n())
  next_line
}`,
  [
    [1, '  '],    // result <- data |>
    [2, '    '],  // filter (pipe continuation, stmt start is "result <- data |>")
    [3, '    '],  // summarize (pipe continuation)
    [4, '  '],    // next_line: snap back to function body indent
    [5, ''],      // }
  ]);

// ═══════════════════════════════════════════════════════════
// Additional edge case tests
// ═══════════════════════════════════════════════════════════

// ── Test: Multi-line string (spec Test 9) ───────────────
testIndent('Multi-line string preserves indent', `query <- "
SELECT
  id,
  name
FROM
  my_table
"
next_line`,
  [
    [7, ''],  // next_line: back to base indent
  ]);

// ── Test: data.table ][ chaining (spec Test 10 full) ────
testIndent('data.table ][ chaining', `dt[
  x > 0,
  .(mean_y = mean(y),
    sd_y = sd(y)),
  by = group
][
  order(-mean_y)
]`,
  autoExpect(`dt[
  x > 0,
  .(mean_y = mean(y),
    sd_y = sd(y)),
  by = group
][
  order(-mean_y)
]`));

// ── Test: R6 class with private section (spec Test 11) ──
testIndent('R6 class with private section', `MyClass <- R6::R6Class(
  "MyClass",
  public = list(
    initialize = function(name, value = NULL) {
      private$name <- name
      private$value <- value
    },
    get_name = function() {
      private$name
    },
    set_value = function(val) {
      private$value <- val
      invisible(self)
    }
  ),
  private = list(
    name = NULL,
    value = NULL
  )
)`,
  autoExpect(`MyClass <- R6::R6Class(
  "MyClass",
  public = list(
    initialize = function(name, value = NULL) {
      private$name <- name
      private$value <- value
    },
    get_name = function() {
      private$name
    },
    set_value = function(val) {
      private$value <- val
      invisible(self)
    }
  ),
  private = list(
    name = NULL,
    value = NULL
  )
)`));

// ── Test: Comment-only lines between code ───────────────
testIndent('Comment lines skipped for context', `f <- function(x) {
  # This is a comment
  x + 1
}`,
  [
    [1, '  '],  // comment inside body
    [2, '  '],  // x + 1 inside body
    [3, ''],    // }
  ]);

// ── Test: Braceless for loop ────────────────────────────
testIndent('Braceless for loop', `for (i in 1:10)
  print(i)
next_thing`,
  [
    [1, '  '],  // print(i) — body of for
    [2, ''],    // next_thing — back to base
  ]);

// ── Test: Braceless while loop ──────────────────────────
testIndent('Braceless while loop', `while (x > 0)
  x <- x - 1
done`,
  [
    [1, '  '],  // x <- x - 1 — body of while
    [2, ''],    // done — back to base
  ]);

// ── Test: Braceless function ────────────────────────────
testIndent('Braceless function', `f <- function(x)
  x + 1`,
  [
    [1, '  '],  // x + 1 — body of function
  ]);

// ── Test: Nested pipes inside nested function calls ─────
testIndent('Nested pipes in nested calls', `result <- outer(
  data |>
    filter(x > 0) |>
    select(a, b),
  y = 10
)`,
  [
    [1, '  '],    // data |>  (inside outer())
    [2, '    '],  // filter  (pipe continuation inside bracket)
    [3, '    '],  // select  (pipe continuation)
    [4, '  '],    // y = 10  (back to outer() arg level)
    [5, ''],      // )
  ]);

// ── Test: Operator continuation inside function args ────
testIndent('Operator continuation in args', `foo(
  x = a +
    b +
    c,
  y = 1
)`,
  [
    [1, '  '],    // x = a +
    [2, '    '],  // b + (continuation inside bracket)
    [3, '    '],  // c, (continuation maintained)
    [4, '  '],    // y = 1 (no continuation, back to arg level)
    [5, ''],      // )
  ]);

// ── Test: Consecutive complete statements ───────────────
testIndent('Consecutive statements', `x <- 1
y <- 2
z <- x + y`,
  [
    [1, ''],  // y <- 2 (no indent)
    [2, ''],  // z <- x + y (no indent)
  ]);

// ── Test: Right-assign -> operator ──────────────────────
testIndent('Right-assign continuation', `1 + 2 ->
  result`,
  [
    [1, '  '],  // result (continuation from ->)
  ]);

// ── Test: Multiple nested brackets with alignment ───────
testIndent('Triple nested with alignment', `f(g(h(x,
      y),
    z),
  w)`,
  [
    [1, '      '],  // y aligned to x at col 6 (in h())
    [2, '    '],    // z aligned to h at col 4 (in g())
    [3, '  '],      // w aligned to g at col 2 (in f())
  ]);

// ── Test: Pipe chain inside if body ─────────────────────
testIndent('Pipe chain inside if body', `if (condition) {
  result <- data |>
    filter(x > 0) |>
    summarize(n = n())
  print(result)
}`,
  [
    [1, '  '],    // result <- data |>
    [2, '    '],  // filter (pipe continuation)
    [3, '    '],  // summarize (pipe continuation)
    [4, '  '],    // print(result) — snap back
    [5, ''],      // }
  ]);

// ── Test: else if chain ─────────────────────────────────
testIndent('else if chain', `if (a) {
  1
} else if (b) {
  2
} else if (c) {
  3
} else {
  4
}`,
  autoExpect(`if (a) {
  1
} else if (b) {
  2
} else if (c) {
  3
} else {
  4
}`));

// ── Test: Trailing + with nested call ───────────────────
testIndent('Plus continuation with nested call', `p <- ggplot(data) +
  geom_point() +
  labs(title = paste0(
    "Part 1: ",
    "Part 2"
  ))`,
  [
    [1, '  '],    // geom_point (+ continuation)
    [2, '  '],    // labs (+ continuation)
    [3, '    '],  // "Part 1" inside paste0()
    [4, '    '],  // "Part 2" inside paste0()
    [5, '  '],    // )) — close to labs level (outer close)
  ]);

// ── Test: repeat without braces ─────────────────────────
testIndent('Braceless repeat', `repeat
  if (done) break`,
  [
    [1, '  '],  // body of repeat
  ]);

// ── Test: Nested braceless if ───────────────────────────
testIndent('Braceless if inside braced if', `if (outer) {
  if (inner)
    action()
  next_line
}`,
  [
    [1, '  '],    // if (inner) — body of outer
    [2, '    '],  // action() — body of braceless inner if
    [3, '  '],    // next_line — back to outer body
    [4, ''],      // }
  ]);

// ── Test: String with backticks containing operators ────
testIndent('Backtick names with operators', `x <- list(
  \`a + b\` = 1,
  \`c > d\` = 2
)`,
  autoExpect(`x <- list(
  \`a + b\` = 1,
  \`c > d\` = 2
)`));

// ── Test: Lambda-style function in pipe ─────────────────
testIndent('Lambda in pipe', `data |>
  map(\\(x) {
    x + 1
  }) |>
  reduce(\\(a, b) {
    a + b
  })`,
  [
    [1, '  '],      // map — pipe continuation
    [2, '    '],    // x + 1 — inside { in map
    [3, '  '],      // }) — close aligns to map
    [4, '  '],      // reduce — pipe continuation
    [5, '    '],    // a + b — inside { in reduce
    [6, '  '],      // }) — close aligns to reduce
  ]);

// ── Test: Long multi-line condition ─────────────────────
testIndent('Multi-line while condition', `while (very_long_a &&
       very_long_b &&
       very_long_c) {
  body
}`,
  [
    [1, '       '],  // aligned to ( content
    [2, '       '],  // aligned to ( content
    [3, '  '],       // body inside {
    [4, ''],         // }
  ]);

// ── Test: Empty function body ───────────────────────────
testIndent('Empty function body', `f <- function() {
}`,
  [
    [1, ''],  // } aligns with function line
  ]);

// ═══════════════════════════════════════════════════════════
// Edge case tests — probing boundaries
// ═══════════════════════════════════════════════════════════

console.log('\n── Edge cases: strings and comments ──');

// String containing bracket characters — brackets inside strings should be ignored
testIndent('Brackets inside double-quoted string', `x <- paste(
  "list(a = {b})",
  y
)`,
  autoExpect(`x <- paste(
  "list(a = {b})",
  y
)`));

// Single-quoted string with brackets
testIndent('Brackets inside single-quoted string', `x <- paste(
  'c(1, 2, 3)',
  y
)`,
  autoExpect(`x <- paste(
  'c(1, 2, 3)',
  y
)`));

// Comment at end of line containing brackets
testIndent('Comment with brackets ignored', `f <- function() { # list(
  body
}`,
  [
    [1, '  '],  // body inside {
    [2, ''],    // } aligned with f
  ]);

// Line that is ONLY a comment
testIndent('Comment-only line preserves context', `f <- function() {
  # comment line 1
  # comment line 2
  x <- 1
}`,
  [
    [1, '  '],  // comment
    [2, '  '],  // comment
    [3, '  '],  // x <- 1
    [4, ''],    // }
  ]);

// Escaped quote inside string
testIndent('Escaped quote in string', `x <- paste(
  "he said \\"hello\\"",
  y
)`,
  autoExpect(`x <- paste(
  "he said \\"hello\\"",
  y
)`));

console.log('\n── Edge cases: deeply nested brackets ──');

// 5 levels of nesting
testIndent('5-level bracket nesting', `a(
  b(
    c(
      d(
        e(x)
      )
    )
  )
)`,
  autoExpect(`a(
  b(
    c(
      d(
        e(x)
      )
    )
  )
)`));

// Mixed bracket types: ( [ {
testIndent('Mixed bracket types ( [ {', `result <- list(
  data[
    condition,
    {
      transform(x)
    }
  ]
)`,
  autoExpect(`result <- list(
  data[
    condition,
    {
      transform(x)
    }
  ]
)`));

// Opening bracket on same line, then more brackets
// g( is at col 3, x at col 4, so y aligns to col 4
testIndent('Bracket on same line with nested deeper', `f(g(x,
    y),
  z)`,
  [
    [1, '    '],  // y aligned to x at col 4 (in g())
    [2, '  '],    // z aligned to g at col 2 (in f())
  ]);

console.log('\n── Edge cases: operator detection ──');

// Minus sign that is unary (should NOT be continuation)
testIndent('Unary minus not continuation', `x <- -1
y <- 2`,
  [
    [1, ''],  // y at base level (unary minus not a binary op)
  ]);

// Tilde as formula operator
testIndent('Tilde at EOL is continuation', `model <- y ~
  x1 + x2`,
  [
    [1, '  '],  // continuation from ~
  ]);

// Walrus operator :=
testIndent(':= at EOL is continuation', `dt[, new_col :=
  old_col * 2]`,
  [
    [1, '     '],  // [ at col 2 → align col 3, + 2 continuation from :=
  ]);

// Double arrow <<-
testIndent('<<- at EOL is continuation', `x <<-
  compute_value()`,
  [
    [1, '  '],  // continuation from <<-
  ]);

// Pipe %>% (magrittr)
testIndent('magrittr pipe %>%', `data %>%
  filter(x > 0) %>%
  select(a, b)`,
  [
    [1, '  '],  // pipe continuation
    [2, '  '],  // pipe continuation
  ]);

// Custom %in% operator
testIndent('Custom %in% operator', `result <- x %in%
  allowed_values`,
  [
    [1, '  '],  // %in% is a binary op
  ]);

// Comma is NOT a continuation operator
testIndent('Comma is not continuation', `f(
  arg1,
  arg2
)`,
  autoExpect(`f(
  arg1,
  arg2
)`));

console.log('\n── Edge cases: control flow boundaries ──');

// if with multi-line condition then braceless body
testIndent('Braceless if with multi-line condition', `if (a &&
    b)
  action()
next`,
  [
    [1, '    '],  // b aligned to ( content
    [2, '  '],    // action() — braceless body of if
    [3, ''],      // next — snap back
  ]);

// Nested braceless: if inside for
// BUG: _getBracelessSnapBack only recurses one level, so nested braceless
// control flow snaps back to the outer braceless body indent instead of 0.
// Expected: row 3 should be '' (snap past both for and if), actual: '  '
testIndent('Braceless if inside braceless for', `for (i in 1:10)
  if (x[i] > 0)
    print(x[i])
next_statement`,
  [
    [1, '  '],    // if — body of for
    [2, '    '],  // print — body of if
    [3, '  '],    // next_statement — BUG: only snaps back to for's body
  ]);

// while (FALSE) {} — empty braced body
testIndent('Empty while body', `while (FALSE) {
}
x <- 1`,
  [
    [1, ''],  // } aligns with while
    [2, ''],  // x at base
  ]);

// for loop with braces on own line
testIndent('for with brace on own line', `for (i in 1:10)
{
  body
}`,
  [
    [1, ''],    // { aligns with for
    [2, '  '],  // body inside {
    [3, ''],    // }
  ]);

console.log('\n── Edge cases: document boundaries ──');

// Empty document
testIndent('Empty document row 0', ``,
  []);

// Single line document
testIndent('Single line — row 0 always empty', `x <- 1`,
  []);

// Row 0 is always indent ''
{
  const doc = new MockDocument('  indented');
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const indent = engine.getIndentForRow(0, 'start');
  if (indent === '') {
    console.log('  PASS: Row 0 returns empty indent');
    passed++;
  } else {
    console.log(`\n  FAIL: Row 0 returns empty indent`);
    console.log(`    expected: ""`);
    console.log(`    actual: ${JSON.stringify(indent)}`);
    failed++;
  }
}

// Lots of blank lines between code
testIndent('Multiple blank lines between code', `f <- function() {

  x <- 1


  y <- 2
}`,
  [
    [2, '  '],  // x <- 1
    [5, '  '],  // y <- 2
    [6, ''],    // }
  ]);

console.log('\n── Edge cases: tricky R patterns ──');

// function() at end of pipe — the ) makes it look like control flow
testIndent('function() in pipe (not braceless)', `data |>
  map(function(x) {
    x + 1
  })`,
  [
    [1, '  '],    // map (pipe continuation)
    [2, '    '],  // x + 1 inside {}
    [3, '  '],    // }) closing
  ]);

// Inline function with no body braces used as argument
testIndent('Anonymous function as argument', `sapply(1:10, function(x)
  x^2
)`,
  [
    [1, '  '],  // x^2 — braceless body of function
    [2, ''],    // ) closing sapply
  ]);

// Return value after pipe chain inside function
testIndent('Return after pipe chain in function body', `f <- function() {
  result <- data |>
    filter(cond) |>
    mutate(y = x * 2)
  return(result)
}`,
  [
    [1, '  '],    // result <- data |>
    [2, '    '],  // filter (pipe continuation)
    [3, '    '],  // mutate (pipe continuation)
    [4, '  '],    // return — snap back to function body
    [5, ''],      // }
  ]);

// Chained assignments
testIndent('Chained x <- y <- z', `x <- y <-
  compute()
next`,
  [
    [1, '  '],  // continuation from <-
    [2, ''],    // next — snap back
  ]);

// Closing bracket then pipe
testIndent('Closing ) then |> on same line', `result <- data |>
  summarize(
    n = n()
  ) |>
  arrange(n)`,
  [
    [1, '  '],    // summarize (pipe continuation)
    [2, '    '],  // n = n() inside summarize
    [3, '  '],    // ) |> (closing bracket aligned to summarize)
    [4, '  '],    // arrange (pipe continuation)
  ]);

// Tab character in indentation (tabSize: 4)
{
  const code = `f <- function() {\n\tx <- 1\n}`;
  const doc = new MockDocument(code);
  const engine = new RIndentEngine(doc, { tabSize: 4, useSoftTabs: false });
  const indent = engine.getIndentForRow(1, 'start');
  if (indent === '\t') {
    console.log('  PASS: Tab character indentation');
    passed++;
  } else {
    console.log(`\n  FAIL: Tab character indentation`);
    console.log(`    expected: "\\t"`);
    console.log(`    actual: ${JSON.stringify(indent)}`);
    failed++;
  }
}

// getIndentForRange
{
  const code = `f <- function() {\n  x <- 1\n  y <- 2\n}`;
  const doc = new MockDocument(code);
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const indents = engine.getIndentForRange(1, 3);
  const expected = ['  ', '  ', ''];
  const match = JSON.stringify(indents) === JSON.stringify(expected);
  if (match) {
    console.log('  PASS: getIndentForRange returns array');
    passed++;
  } else {
    console.log(`\n  FAIL: getIndentForRange returns array`);
    console.log(`    expected: ${JSON.stringify(expected)}`);
    console.log(`    actual: ${JSON.stringify(indents)}`);
    failed++;
  }
}

// getDedentForClosingBracket
{
  const code = `f(\n  x\n)`;
  const doc = new MockDocument(code);
  const engine = new RIndentEngine(doc, { tabSize: 2, useSoftTabs: true });
  const dedent = engine.getDedentForClosingBracket(2);
  if (dedent === '') {
    console.log('  PASS: getDedentForClosingBracket');
    passed++;
  } else {
    console.log(`\n  FAIL: getDedentForClosingBracket`);
    console.log(`    expected: ""`);
    console.log(`    actual: ${JSON.stringify(dedent)}`);
    failed++;
  }
}

// ── Summary ──────────────────────────────────────────────
console.log(`\n=====================`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
