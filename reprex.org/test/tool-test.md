# Tool Test Suite

Paste any of these prompts into reprex.org chat to run an LLM-driven tool audit.
Each prompt is self-contained — start a fresh session before each test.

---

## Test 1: Standard Tool Audit

Tests all tools for basic functionality, correct output, environment cleanliness,
ANSI artifact detection, and variable leak detection.

```
Run a comprehensive tool audit. For each tool, test it and report pass/fail. Execute these tests IN ORDER, waiting for each to complete:

1. RunR: Run cat("hello"); 1+1; warning("test warning")
2. Write: Write a file to data/test.csv with content a,b,c\n1,2,3\n4,5,6 (tests subdirectory creation)
3. Read: Read back data/test.csv
4. Edit: Edit data/test.csv — replace 4,5,6 with 7,8,9
5. Read: Read data/test.csv again to confirm the edit
6. Write: Write analysis.R with content library(dplyr)\nmtcars |> summarize(mean_mpg = mean(mpg))
7. ListFiles: List files in the working directory (non-recursive)
8. ListFiles: List files recursively
9. Glob: Find **/*.csv
10. Glob: Find **/*.R
11. Grep: Search for mean across all files
12. Grep: Search for 4,5,6 in data/test.csv (should NOT be found — we edited it)
13. ListRObjects: List objects (should be clean — no internal __var__ or tool temp variables)
14. RunR: Run df <- mtcars |> head(3); print(df) then immediately call ListRObjects — confirm df is visible but no tool internals
15. Read: Try reading nonexistent_file.txt (should get clean "File not found" error, no ANSI artifacts)
16. RunR: Run library(ggplot2); ggplot(mtcars, aes(wt, mpg)) + geom_point() (test plot output)
17. AskUserQuestion: Ask "Did plots render correctly?" with options ["Yes", "No"]
18. TodoWrite: Create a todo with 2 items: "Review test results" (pending) and "Report findings" (pending)

After all tests, provide a summary table like this:

| # | Tool | Status | Notes |
|---|------|--------|-------|

Note any ANSI escape codes [?25h or \x1b artifacts in ANY output. Note if ListRObjects shows any __var__ bindings or tool internals like files, results, done, f, lines, matches.
```

### Expected: 18/18 PASS

**What this validates:**
- RunR: stdout, stderr, warnings, plots, widget rendering, package auto-install
- Write: file creation, subdirectory auto-creation
- Read: file reading, line numbering, "File not found" error handling
- Edit: exact string replacement with verification
- ListFiles: non-recursive and recursive directory listing
- Glob: recursive pattern matching via glob2rx
- Grep: content search, negative match verification
- ListRObjects: environment cleanliness (no __var__ leaks, no tool temp variables)
- AskUserQuestion: interactive prompt with options
- TodoWrite: task creation and status tracking
- Cross-cutting: no ANSI escape codes in any output

---

## Test 2: Edge Cases — Escaping, Special Characters, Multi-line Edits

Tests the binding architecture's handling of special characters, regex metacharacters,
paths with spaces, empty files, and multi-line edit operations.

```
Run edge case tests for the tool system. Execute IN ORDER:

1. Write test_special.R with this EXACT content (preserve all quotes, backslashes, special chars):
# Comment with "quotes" and 'apostrophes'
x <- "hello\nworld"
regex <- "^[a-z]+\\.(csv|tsv)$"
path <- "C:\\Users\\data"
msg <- paste0("it's ", '"fine"')
backtick <- `name`

2. Read test_special.R — verify every character matches exactly (quotes, backslashes, backtick)

3. Edit test_special.R — replace regex <- "^[a-z]+\\.(csv|tsv)$" with regex <- ".*\\.csv$" (the old_string contains regex metacharacters [ ] ( ) ^ $ + \\ — they should be matched literally, not as regex)

4. Read test_special.R — confirm only the regex line changed, everything else intact

5. Write a file to "my data/results file.csv" with content x,y\n1,2\n3,4 (tests path with spaces and auto subdirectory creation)

6. Read "my data/results file.csv" — confirm content

7. Glob **/*.csv — should find both data/test.csv (if it exists from prior tests) and "my data/results file.csv"

8. Glob **/*.R — should find test_special.R and analysis.R (if from prior tests)

9. Grep for the literal pattern ^[a-z]+ across all files (this IS a regex — should match lines starting with lowercase letters)

10. Grep for the literal string paste0 in test_special.R specifically (using the path parameter)

11. Write empty_file.txt with an empty string ""

12. Read empty_file.txt — should handle gracefully (empty file message, not an error)

13. ListRObjects on a clean session — should show nothing or only objects from prior RunR calls, no tool internals

14. Edit test_special.R — replace these TWO lines (multi-line old_string):
# Comment with "quotes" and 'apostrophes'
x <- "hello\nworld"
WITH this single line:
x <- "replaced"

15. Read test_special.R — confirm the multi-line edit worked (first two lines replaced with one, rest intact)

After all tests, provide a summary table with PASS/FAIL for each. Note any character corruption, escaping issues, or unexpected behavior. Pay special attention to whether backslashes, quotes, and backticks survived the Write->Read round-trip intact.
```

### Expected: 15/15 PASS

**What this validates:**
- Write/Read round-trip with backslashes, nested quotes, backticks, regex metacharacters
- Edit with regex metacharacters in old_string (fixed=TRUE matching)
- File paths with spaces (directory and filename)
- Empty file handling
- Multi-line edit (replacing 2 lines with 1)
- Glob finding files in space-containing paths
- Grep with actual regex patterns vs literal strings

---

## Test 3: Rapid Sequential Tool Calls (Prompt Race Regression)

Tests that back-to-back tool calls don't suffer from prompt timing race conditions.
This specifically targets a bug where the rm() cleanup prompt from call N could
steal call N+1's onPrompt hook, causing it to resolve with empty output.

```
Run rapid sequential tool tests. Execute these as fast as possible, IN ORDER:

1. Write test1.R with content: x <- mean(1:10)
2. Write test2.R with content: y <- sum(1:100)
3. Write test3.R with content: z <- sd(rnorm(1000))
4. Grep for "mean" across all files — should find test1.R
5. Grep for "sum" across all files — should find test2.R
6. Grep for "sd" across all files — should find test3.R
7. Grep for "<-" across all files — should find all three
8. Read test1.R
9. Read test2.R
10. Read test3.R
11. Glob **/*.R — should find all three files
12. ListFiles recursively
13. Edit test1.R — replace mean with median
14. Edit test2.R — replace sum with prod
15. Edit test3.R — replace sd with var
16. Grep for "median" — should find test1.R
17. Grep for "prod" — should find test2.R
18. Grep for "var" — should find test3.R
19. Grep for "mean" — should NOT find any matches (we replaced it)
20. ListRObjects — should be clean, no tool internals

After all tests, provide a summary table. The critical check: ALL Grep calls (tests 4-7 and 16-19) must return correct results. If any Grep returns empty when it shouldn't, that's a prompt race regression.
```

### Expected: 20/20 PASS

**What this validates:**
- Rapid Write → Write → Write sequence
- Rapid Grep → Grep → Grep → Grep sequence (the original race condition trigger)
- Rapid Read → Read → Read sequence
- Rapid Edit → Edit → Edit sequence
- Grep correctness after edits (positive and negative matches)
- No variable leaks after 20 sequential tool calls

---

## Test 4: RunR Integration — Packages, Plots, Widgets, Data

Tests RunR-specific functionality: package auto-install, plot rendering,
HTML widget rendering, and data analysis workflows.

```
Run RunR integration tests. Execute IN ORDER:

1. RunR: library(dplyr); mtcars |> group_by(cyl) |> summarize(mean_mpg = mean(mpg), n = n()) |> print()
2. RunR: library(ggplot2); ggplot(mtcars, aes(x = factor(cyl), y = mpg, fill = factor(cyl))) + geom_boxplot() + theme_minimal() + labs(title = "MPG by Cylinder Count")
3. RunR: library(reactable); reactable(head(mtcars, 10))
4. RunR: library(echarts4r); mtcars |> e_charts(wt) |> e_scatter(mpg, symbol_size = 10) |> e_title("Weight vs MPG")
5. Write data/sales.csv with content: month,revenue,units\nJan,10000,150\nFeb,12000,180\nMar,9500,140\nApr,15000,220\nMay,13000,195
6. RunR: sales <- read.csv("data/sales.csv"); str(sales); summary(sales)
7. RunR: library(ggplot2); ggplot(sales, aes(x = month, y = revenue)) + geom_col(fill = "steelblue") + theme_minimal()
8. ListRObjects — should show sales and any objects from prior steps
9. RunR: library(gt); sales |> gt() |> tab_header(title = "Monthly Sales Report")
10. AskUserQuestion: "Did all visualizations render correctly? (boxplot, scatter widget, bar chart, gt table, reactable)" with options ["All rendered", "Some missing", "None rendered"]

After all tests, provide a summary. Note which visualizations rendered and which didn't.
```

### Expected: 10/10 PASS

**What this validates:**
- Package auto-install from WebR repo (dplyr, ggplot2, reactable, echarts4r, gt)
- Static plots (ggplot2)
- Interactive HTML widgets (reactable, echarts4r)
- Static HTML tables (gt)
- CSV file creation and reading via R
- Data analysis workflow (read → analyze → visualize)
- Object persistence across RunR calls (sales data frame)
