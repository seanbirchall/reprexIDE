/**
 * WebR Runtime
 * 
 * Handles WebR initialization, configuration, and the output loop.
 * Decoupled from UI - communicates via callback handlers.
 */

import { WebR } from './lib/webr/webr.mjs';

let webR = null;
let isReady = false;
let outputLoopRunning = false;
let handlers = null;

// Plot state - accumulate slices, send on completion
let currentPlotCanvas = null;
let currentPlotCtx = null;
let plotPending = false;  // True when we have unsent plot data

/**
 * Initialize WebR with all configuration
 *
 * @param {object} outputHandlers - Output callback handlers
 * @param {object} [options]
 * @param {boolean} [options.persistLibrary=false] - When true, add /opfs/library/<R ver>
 *   to .libPaths() and redirect webR's install_vfs_image to install_tgz so packages
 *   extract to OPFS and persist across reloads. When false, webR's native WORKERFS
 *   behavior is used (fast first install, no persistence).
 */
export async function initWebR(outputHandlers, options = {}) {
  handlers = outputHandlers;
  const persistLibrary = !!options.persistLibrary;

  try {
    webR = new WebR({
      baseUrl: '/lib/webr/',
      channelType: 1
    });
    await webR.init();

    // Mount OPFS at /opfs for persistent browser-native storage. This happens
    // unconditionally — users get /opfs for data files, databases, etc. even
    // when library persistence is off. Library persistence is a separate opt-in.
    try {
      const [openerSrc, pluginSrc] = await Promise.all([
        fetch('/lib/opfs/opfs-opener.js').then(r => r.text()),
        fetch('/lib/opfs/opfs-fs.js').then(r => r.text()),
      ]);
      globalThis.__opfs_opener_src = openerSrc;
      await webR.evalRVoid(`webr::eval_js(${JSON.stringify(pluginSrc + ';0')})`);
      await webR.evalRVoid(`webr::eval_js("OPFS.mount('/opfs'); 0")`);
    } catch (e) {
      console.error('OPFS mount failed:', e);
    }

    // Load markdown-it render pipeline into the WebR worker's global scope.
    // Uses importScripts (synchronous in workers) via eval_js — the eval_js
    // command itself is tiny, so R's 10K string limit doesn't apply.
    try {
      await webR.evalRVoid(
        `webr::eval_js("importScripts('${location.origin}/lib/js/reprex-render.js'); 0")`
      );
    } catch (e) {
      console.error('reprex-render.js load failed:', e);
    }

    if (persistLibrary) {
      // Point library path at OPFS so installed packages persist across sessions.
      // Version-scoped (e.g. /opfs/library/4.5) so webR R-version upgrades don't
      // try to load packages compiled against a different R.
      await webR.evalRVoid(`
        local({
          r_ver <- paste(R.version$major, strsplit(R.version$minor, "\\\\.")[[1]][1], sep = ".")
          lib <- file.path("/opfs/library", r_ver)
          dir.create(lib, recursive = TRUE, showWarnings = FALSE)
          .libPaths(c(lib, .libPaths()))
        })
      `);

      // Clean up stale package directories from WORKERFS era (no DESCRIPTION = empty shell).
      // Safe to run every session — only removes directories that can't work anyway.
      await webR.evalRVoid(`
        local({
          lib <- .libPaths()[1]
          if (startsWith(lib, "/opfs/") && dir.exists(lib)) {
            pkgs <- list.dirs(lib, recursive = FALSE)
            for (p in pkgs) {
              if (!file.exists(file.path(p, "DESCRIPTION"))) {
                unlink(p, recursive = TRUE)
              }
            }
          }
        })
      `);
    }

    // Set custom package repos (scrapeable repo first, then r-wasm fallback)
    await webR.evalRVoid(`
      options(webr_pkg_repos = c(
        "https://repo.scrapeable.com/packages/webr",
        "https://repo.r-wasm.org"
      ))
    `);

    if (persistLibrary) {
      // Force extract-to-disk so installed packages persist on OPFS.
      // webR's native install() calls install_vfs_image() by default, which
      // mounts the package .tgz as a read-only in-memory WORKERFS overlay —
      // bytes never touch the filesystem, so nothing survives reload. We
      // monkey-patch install_vfs_image to call install_tgz (same signature)
      // which does a real untar() into .libPaths()[1]. Since that path is
      // /opfs/library/<R ver>, the extracted files are on OPFS and persist.
      //
      // When persistLibrary is false we skip this — native install_vfs_image
      // does its fast WORKERFS overlay, matching webr.sh behavior.
      await webR.evalRVoid(`
        local({
          ns <- asNamespace("webr")
          orig_tgz <- ns$install_tgz
          unlockBinding("install_vfs_image", ns)
          assign("install_vfs_image", function(repo, lib, pkg, pkg_ver) {
            orig_tgz(repo, lib, pkg, pkg_ver)
          }, envir = ns)
          lockBinding("install_vfs_image", ns)
        })
      `);
    }

    // Auto-install on library()/require() miss. shim_install() shims
    // library/require/requireNamespace so they install AND attach in one go —
    // more reliable than global_prompt_install(), which installs but doesn't
    // attach, producing a confusing "package loaded but functions missing"
    // state that needs a second library() call to recover.
    await webR.evalRVoid('webr::shim_install()');

    // Auto-install on rlang::check_installed() miss — covers ggplot2's MASS case
    // and other rlang-mediated installs that shim_install doesn't catch.
    await webR.evalRVoid(`
      options(webr.show_menu = FALSE)
      globalCallingHandlers(
        rlib_error_package_not_found = function(cnd) {
          message("Auto-installing: ", paste(cnd$pkg, collapse = ", "))
          ok <- tryCatch({ webr::install(cnd$pkg); TRUE },
                        error = function(e) { message("Install failed: ", conditionMessage(e)); FALSE })
          if (ok) invokeRestart("rlib_restart_package_not_found")
        }
      )
    `, { withHandlers: false });
    
    // Install viewer, pager, and canvas
    await webR.evalRVoid('webr::viewer_install()');
    await webR.evalRVoid('webr::pager_install()');
    await webR.evalRVoid(`
      webr::canvas_install(
        width = getOption("webr.fig.width", 672),
        height = getOption("webr.fig.height", 504)
      )
    `);
    
    // Close any existing canvas devices
    await webR.evalRVoid(`
      local({
        repeat {
          devices <- dev.list()
          idx <- which(names(devices) == "canvas")
          if (length(idx) == 0) break
          dev.off(devices[idx[1]])
        }
        rm(devices)
        rm(idx)
      })
    `);
    
    // Route install.packages() to webr::install() for WASM binaries.
    // Replace in utils namespace so `utils::install.packages()` is also caught.
    // shim_install() above handles library()/require(); this handles the
    // separate install.packages() entry point.
    await webR.evalRVoid(`
      local({
        ns <- asNamespace("utils")
        unlockBinding("install.packages", ns)
        assign("install.packages", function(pkgs, ...) webr::install(pkgs), envir = ns)
        lockBinding("install.packages", ns)
      })
    `);

    // Override menu() to auto-accept in non-interactive WebR.
    // R packages sometimes call menu() during load (e.g., httr2 asking about
    // JSON parsers). Without this, the prompt loops forever since there's no
    // stdin in WebR's Emscripten environment.
    // Attached to a named environment on the search path (position 2, after
    // .GlobalEnv but before utils). This overrides utils::menu without
    // polluting the user's workspace — ls() won't show it.
    await webR.evalRVoid(`
      local({
        e <- new.env(parent = emptyenv())
        e$menu <- function(choices, graphics = FALSE, title = NULL) {
          if (!is.null(title) && nzchar(title)) message(title)
          for (i in seq_along(choices)) message(i, ": ", choices[i])
          message("(auto-selected 1)")
          1L
        }
        attach(e, name = "reprex:shims", pos = 2L)
      })
    `);

    // Install completion helpers for the completion bridge
    await webR.evalRVoid(`
      # Configure R's built-in completion system
      utils::rc.settings(
        ops = TRUE, ns = TRUE, args = TRUE, func = TRUE,
        ipck = TRUE, S3 = TRUE, data = TRUE, help = TRUE
      )

      .reprex.get_type <- function(object) {
        if (is.function(object)) return("function")
        if (inherits(object, "data.frame")) return("data.frame")
        if (is.environment(object)) return("environment")
        if (is.list(object)) return("list")
        if (is.vector(object) || is.factor(object)) return("vector")
        "object"
      }

      .reprex.get_meta <- function(obj, type) {
        tryCatch(
          switch(type,
            "data.frame" = paste0(nrow(obj), " x ", ncol(obj)),
            "list" = paste0("list(", length(obj), ")"),
            "environment" = paste0("env(", length(ls(obj)), ")"),
            "vector" = paste0(typeof(obj), "[", length(obj), "]"),
            "function" = {
              env_name <- environmentName(environment(obj))
              if (nzchar(env_name) && env_name != "R_GlobalEnv") {
                paste0("{", env_name, "}")
              } else {
                "function"
              }
            },
            ""
          ),
          error = function(e) ""
        )
      }

      .reprex.complete <- function(line, cursor_pos) {
        utils:::.assignLinebuffer(line)
        utils:::.assignEnd(cursor_pos)
        utils:::.guessTokenFromLine()
        utils:::.completeToken()
        completions <- utils:::.retrieveCompletions()
        n <- length(completions)
        if (n == 0) return(list(values = character(0), types = character(0), metas = character(0)))
        clean <- sub("\\\\($", "", completions)
        types <- character(n)
        metas <- character(n)
        for (i in seq_len(n)) {
          comp <- clean[i]
          if (endsWith(completions[i], "::")) { types[i] <- "package"; next }
          tryCatch({
            obj <- get(comp, envir = .GlobalEnv)
            types[i] <- .reprex.get_type(obj)
            metas[i] <- .reprex.get_meta(obj, types[i])
          }, error = function(e) {
            tryCatch({
              obj <- eval(parse(text = comp))
              types[i] <<- .reprex.get_type(obj)
              metas[i] <<- .reprex.get_meta(obj, types[i])
            }, error = function(e2) { types[i] <<- "object" })
          })
        }
        list(values = clean, types = types, metas = metas)
      }

      .reprex.signature <- function(fn_name) {
        tryCatch({
          fn <- eval(parse(text = fn_name))
          if (!is.function(fn)) return(NULL)
          args <- formals(fn)
          if (is.null(args)) return(list(
            name = fn_name, args = character(0),
            signature = paste0(fn_name, "()"), arg_strings = character(0)
          ))
          arg_strs <- mapply(function(nm, default_val) {
            if (is.name(default_val) && nchar(as.character(default_val)) == 0) nm
            else paste0(nm, " = ", deparse(default_val, width.cutoff = 40)[1])
          }, names(args), args, USE.NAMES = FALSE)
          list(
            name = fn_name, args = names(args),
            signature = paste0(fn_name, "(", paste(arg_strs, collapse = ", "), ")"),
            arg_strings = arg_strs
          )
        }, error = function(e) NULL)
      }

      .reprex.pkg_exports <- function(pkg_name) {
        tryCatch({
          exports <- getNamespaceExports(pkg_name)
          ns <- asNamespace(pkg_name)
          n <- length(exports)
          types <- character(n)
          metas <- character(n)
          for (i in seq_len(n)) {
            tryCatch({
              obj <- get(exports[i], envir = ns)
              types[i] <- .reprex.get_type(obj)
              metas[i] <- .reprex.get_meta(obj, types[i])
            }, error = function(e) { types[i] <<- "object" })
          }
          list(values = exports, types = types, metas = metas)
        }, error = function(e) list(values = character(0), types = character(0), metas = character(0)))
      }

      .reprex.members <- function(obj_name) {
        tryCatch({
          obj <- eval(parse(text = obj_name), envir = .GlobalEnv)
          nms <- if (is.data.frame(obj) || is.list(obj)) names(obj)
                 else if (isS4(obj)) methods::slotNames(obj)
                 else if (is.environment(obj)) ls(obj)
                 else names(obj)
          n <- length(nms)
          if (n == 0) return(list(values = character(0), types = character(0), metas = character(0)))
          types <- character(n)
          metas <- character(n)
          for (i in seq_len(n)) {
            tryCatch({
              member <- obj[[nms[i]]]
              types[i] <- .reprex.get_type(member)
              metas[i] <- .reprex.get_meta(member, types[i])
            }, error = function(e) { types[i] <<- "column" })
          }
          list(values = nms, types = types, metas = metas)
        }, error = function(e) list(values = character(0), types = character(0), metas = character(0)))
      }
    `);

    // Install .reprex.render() and helpers for Rmd/Qmd rendering.
    // Pipeline: knitr::knit() → strip YAML → inline figures → markdown-it → assemble HTML
    // All inlining happens in R. Output is a fully self-contained HTML document
    // that survives cross-origin travel (console → reprex → viewer).
    await webR.evalRVoid(`
      .reprex.strip_yaml <- function(md) {
        sub("(?s)^---\\\\s*\\\\n.*?\\\\n---\\\\s*\\\\n", "", md, perl = TRUE)
      }

      # Extract <!--html_preserve-->...<!--/html_preserve--> blocks before
      # markdown-it processing, replace with placeholders, restore after.
      # knitr uses these markers to protect complex HTML (gt tables, widgets)
      # from being mangled by downstream processors.
      .reprex.extract_preserved <- function(md) {
        preserved <- list()
        pattern <- "<!--html_preserve-->([\\\\s\\\\S]*?)<!--/html_preserve-->"
        m <- gregexpr(pattern, md, perl = TRUE)
        matches <- regmatches(md, m)[[1]]
        for (i in seq_along(matches)) {
          key <- sprintf("<!--PRESERVED_%d-->", i)
          inner <- sub("<!--html_preserve-->", "", matches[i], fixed = TRUE)
          inner <- sub("<!--/html_preserve-->", "", inner, fixed = TRUE)
          preserved[[key]] <- inner
          md <- sub(matches[i], key, md, fixed = TRUE)
        }
        list(md = md, preserved = preserved)
      }

      .reprex.restore_preserved <- function(html, preserved) {
        for (key in names(preserved)) {
          html <- sub(key, preserved[[key]], html, fixed = TRUE)
        }
        html
      }

      .reprex.file_to_data_url <- function(path) {
        if (!file.exists(path)) return(NULL)
        ext <- tolower(tools::file_ext(path))
        mime <- switch(ext,
          svg = "image/svg+xml", png = "image/png",
          jpg = , jpeg = "image/jpeg", gif = "image/gif",
          NULL
        )
        if (is.null(mime)) return(NULL)
        bytes <- readBin(path, "raw", file.info(path)$size)
        b64 <- jsonlite::base64_enc(bytes)
        sprintf("data:%s;base64,%s", mime, b64)
      }

      .reprex.replace_inline_markers <- function(text) {
        pattern <- "__INLINE__([^\\\\)\\\\s\\"']+)"
        m <- gregexpr(pattern, text, perl = TRUE)
        tokens <- regmatches(text, m)[[1]]
        if (length(tokens) == 0) return(text)
        for (tok in unique(tokens)) {
          path <- sub("^__INLINE__", "", tok)
          data_url <- .reprex.file_to_data_url(path)
          if (is.null(data_url)) {
            text <- gsub(tok, path, text, fixed = TRUE)
          } else {
            text <- gsub(tok, data_url, text, fixed = TRUE)
          }
        }
        text
      }

      .reprex.inline_figures <- function(md) {
        # Phase 1: mark HTML <img src="path"> tags
        md <- gsub(
          '<img([^>]*?)src="([^"]+\\\\.(svg|png|jpe?g|gif))"',
          '<img\\\\1src="__INLINE__\\\\2"',
          md, perl = TRUE
        )
        # Phase 2: mark markdown ![alt](path) references
        md <- gsub(
          '!\\\\[([^\\\\]]*)\\\\]\\\\(([^)]+\\\\.(svg|png|jpe?g|gif))([^)]*)\\\\)',
          '![\\\\1](__INLINE__\\\\2\\\\4)',
          md, perl = TRUE
        )
        # Phase 3: replace all __INLINE__ markers with data URLs
        .reprex.replace_inline_markers(md)
      }

      .reprex.inline_deps <- function(deps) {
        tags <- character(0)
        for (d in deps) {
          if (is.null(d$src$file)) next
          base <- d$src$file
          # Resolve relative package paths via system.file
          if (!is.null(d$package)) {
            resolved <- system.file(base, package = d$package)
            if (nzchar(resolved)) base <- resolved
          }
          for (css in d$stylesheet) {
            path <- file.path(base, css)
            if (!file.exists(path)) {
              tags <- c(tags, sprintf("<!-- missing: %s -->", css))
              next
            }
            content <- paste(readLines(path, warn = FALSE), collapse = "\\n")
            content <- gsub("</style", "<\\\\/style", content, fixed = TRUE)
            tags <- c(tags, sprintf("<style>\\n%s\\n</style>", content))
          }

          for (js in d$script) {
            path <- file.path(base, js)
            if (!file.exists(path)) {
              tags <- c(tags, sprintf("<!-- missing: %s -->", js))
              next
            }
            content <- paste(readLines(path, warn = FALSE), collapse = "\\n")
            # Escape </script> in JS content to prevent premature tag close
            content <- gsub("</script", "<\\\\/script", content, fixed = TRUE)
            tags <- c(tags, sprintf("<script>\\n%s\\n</script>", content))
          }

          if (!is.null(d$head)) {
            tags <- c(tags, d$head)
          }
        }
        paste(tags, collapse = "\\n")
      }

      # Parse YAML front matter into a list. Shared by all YAML consumers.
      .reprex.parse_yaml <- function(input) {
        lines <- readLines(input, n = 50, warn = FALSE)
        if (length(lines) == 0 || lines[1] != "---") return(list())
        end <- which(lines[-1] == "---")[1]
        if (is.na(end)) return(list())
        yaml_text <- paste(lines[2:end], collapse = "\\n")
        meta <- tryCatch(yaml::yaml.load(yaml_text), error = function(e) NULL)
        if (is.null(meta)) return(list())
        # Flatten nested output options (output: html_document: toc: true)
        fmt <- if (!is.null(meta$output)) meta$output else meta$format
        if (is.list(fmt)) {
          fmt_opts <- fmt[[1]]
          if (is.list(fmt_opts)) {
            for (k in names(fmt_opts)) meta[[k]] <- fmt_opts[[k]]
          }
          meta$.fmt_name <- names(fmt)[1]
        } else if (is.character(fmt)) {
          meta$.fmt_name <- fmt
        }
        meta
      }

      .reprex.check_yaml_format <- function(meta) {
        fmt <- meta$.fmt_name
        if (is.null(fmt)) return(invisible(NULL))
        html_fmts <- c("html_document", "html", "html_vignette",
                        "html_notebook", "ioslides_presentation",
                        "slidy_presentation")
        if (!tolower(fmt) %in% html_fmts) {
          message(sprintf(
            "Warning: output format '%s' is not supported in this environment. Rendering as HTML instead.",
            fmt
          ))
        }
        invisible(NULL)
      }

      # knit_print method for htmlwidgets: emit HTML + register deps
      # instead of falling through to webshot screenshot.
      .reprex.knit_print_htmlwidget <- function(x, ..., options = NULL) {
        html <- htmltools::renderTags(x)
        knitr::knit_meta_add(html$dependencies)
        knitr::asis_output(html$html)
      }

      # Get theme dependencies from installed packages.
      # highlight_theme: which highlight.js CSS to use (default, tango, etc.)
      .reprex.get_theme_deps <- function(highlight_theme = "default") {
        deps <- list()
        tryCatch({
          deps <- c(deps, bslib::bs_theme_dependencies(bslib::bs_theme()))
        }, error = function(e) NULL)
        # highlight.js from rmarkdown — select CSS by theme name
        tryCatch({
          hl <- system.file("rmd/h/highlightjs", package = "rmarkdown")
          if (nzchar(hl) && dir.exists(hl)) {
            css_file <- paste0(highlight_theme, ".css")
            if (!file.exists(file.path(hl, css_file))) css_file <- "default.css"
            deps <- c(deps, list(htmltools::htmlDependency(
              "highlightjs", "1.0", src = hl,
              script = "highlight.js", stylesheet = css_file
            )))
          }
        }, error = function(e) NULL)
        tryCatch({
          rmd_h <- system.file("rmd/h", package = "rmarkdown")
          if (nzchar(rmd_h) && file.exists(file.path(rmd_h, "default.css"))) {
            deps <- c(deps, list(htmltools::htmlDependency(
              "rmarkdown-default", "1.0", src = rmd_h,
              stylesheet = "default.css"
            )))
          }
        }, error = function(e) NULL)
        deps
      }

      # Build title block HTML from parsed YAML metadata.
      .reprex.build_title_html <- function(meta) {
        parts <- character(0)
        if (!is.null(meta$title))
          parts <- c(parts, sprintf('<h1 class="title toc-ignore">%s</h1>', meta$title))
        if (!is.null(meta$author))
          parts <- c(parts, sprintf('<h4 class="author">%s</h4>', meta$author))
        if (!is.null(meta$date))
          parts <- c(parts, sprintf('<h4 class="date">%s</h4>', meta$date))
        if (length(parts) > 0)
          paste0('<div class="container-fluid main-container">',
                 '<div id="header">', paste(parts, collapse = "\\n"), '</div>')
        else ""
      }

      # Post-processing: code folding (wrap source code in <details>)
      .reprex.apply_code_folding <- function(html, mode) {
        if (is.null(mode) || !mode %in% c("hide", "show")) return(html)
        open_attr <- if (mode == "show") " open" else ""
        html <- gsub(
          '(<pre><code class="language-[^"]*">)',
          sprintf('<details%s><summary>Code</summary>\\\\1', open_attr),
          html, perl = TRUE
        )
        html <- gsub('(</code></pre>)', '\\\\1</details>', html, perl = TRUE)
        html
      }

      # Post-processing: number sections (prepend 1.2.3 to headings)
      .reprex.apply_number_sections <- function(html) {
        counters <- integer(6)
        pattern <- '<h([1-6])([^>]*)>'
        m <- gregexpr(pattern, html, perl = TRUE)
        matches <- regmatches(html, m)[[1]]
        for (match in matches) {
          parsed <- regmatches(match, regexec(pattern, match, perl = TRUE))[[1]]
          level <- as.integer(parsed[2])
          if (grepl('toc-ignore', match)) next
          counters[level] <- counters[level] + 1
          if (level < 6) counters[(level+1):6] <- 0
          num <- paste(counters[1:level], collapse = ".")
          num <- sub("^0\\\\.", "", num)
          replacement <- sprintf('<h%s%s><span class="header-section-number">%s</span> ',
                                 parsed[2], parsed[3], num)
          html <- sub(match, replacement, html, fixed = TRUE)
        }
        html
      }

      .reprex.render <- function(input, ...) {
        meta <- .reprex.parse_yaml(input)
        .reprex.check_yaml_format(meta)

        fig_dir <- tempfile("figure-", fileext = "/")
        dir.create(fig_dir, recursive = TRUE, showWarnings = FALSE)

        # Chunk defaults matching rmarkdown html_document
        old_opts <- knitr::opts_chunk$get(c("dev", "fig.path", "fig.retina",
          "fig.align", "fig.width", "fig.height", "dpi", "error"))
        old_knit_opts <- knitr::opts_knit$get("rmarkdown.pandoc.to")
        knitr::opts_chunk$set(
          dev = "svg", fig.path = fig_dir, fig.retina = 2,
          fig.align = "center", fig.width = 7, fig.height = 5,
          dpi = 96, error = TRUE
        )
        knitr::opts_knit$set(rmarkdown.pandoc.to = "html")
        on.exit({
          knitr::opts_chunk$set(old_opts)
          knitr::opts_knit$set(rmarkdown.pandoc.to = old_knit_opts)
        }, add = TRUE)

        # df_print: kable — register knit_print for data.frames
        if (identical(meta$df_print, "kable")) {
          registerS3method("knit_print", "data.frame", function(x, ...) {
            knitr::asis_output(knitr::kable(x, format = "html"))
          }, envir = asNamespace("knitr"))
        }

        md_file <- knitr::knit(input, quiet = TRUE)
        deps <- knitr::knit_meta(class = "html_dependency", clean = TRUE)

        # Merge theme deps with widget deps (highlight theme from YAML)
        hl_theme <- if (!is.null(meta$highlight)) meta$highlight else "default"
        theme_deps <- .reprex.get_theme_deps(highlight_theme = hl_theme)
        all_deps <- c(theme_deps, deps)

        md_text <- paste(readLines(md_file), collapse = "\\n")
        md_text <- .reprex.strip_yaml(md_text)
        md_text <- .reprex.inline_figures(md_text)

        # Extract preserved HTML (gt tables, widgets) before markdown-it
        pres <- .reprex.extract_preserved(md_text)
        md_text <- pres$md

        body_html <- webr::eval_js(sprintf(
          "globalThis.reprex.renderMarkdown(%s)",
          jsonlite::toJSON(md_text, auto_unbox = TRUE)
        ))

        # Restore preserved HTML after markdown-it
        body_html <- .reprex.restore_preserved(body_html, pres$preserved)

        head_html <- .reprex.inline_deps(all_deps)
        title_html <- .reprex.build_title_html(meta)

        html <- sprintf('<!DOCTYPE html>
<html><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
%s
<style>
img, svg { max-width: 100%%; height: auto; }
.figure { text-align: center; margin: 1rem 0; }
.figure .caption { font-style: italic; color: #6c757d; margin-top: .5rem; }
table { width: 100%%; margin-bottom: 1rem; border-collapse: collapse; }
table th, table td { padding: .5rem; vertical-align: top; border: 1px solid #dee2e6; }
table thead th { background-color: #f8f9fa; border-bottom: 2px solid #dee2e6; font-weight: 600; }
table tbody tr:nth-child(even) { background-color: rgba(0,0,0,.02); }
table caption { padding: .5rem 0; font-style: italic; color: #6c757d; caption-side: top; }
.note, .warning, .tip, .caution, .important { border-left: 4px solid; padding: .75rem 1rem; margin: 1rem 0; border-radius: .25rem; }
.note { border-color: #0d6efd; background: #e7f1ff; }
.warning { border-color: #ffc107; background: #fff9e6; }
.tip { border-color: #198754; background: #e8f5e9; }
.caution { border-color: #fd7e14; background: #fff3e0; }
.important { border-color: #dc3545; background: #fce4ec; }
details { margin-bottom: .5rem; }
details summary { cursor: pointer; color: #6c757d; font-size: .85rem; margin-bottom: .25rem; }
.header-section-number { margin-right: .5rem; color: #6c757d; }
</style>
</head><body>
%s
%s
<script>if(typeof hljs!=="undefined"){hljs.highlightAll?hljs.highlightAll():hljs.initHighlighting&&hljs.initHighlighting();}</script>
</body></html>',
          head_html, title_html, body_html
        )

        # Post-processing: apply YAML-driven transforms
        if (isTRUE(meta$code_folding %in% c("hide", "show")))
          html <- .reprex.apply_code_folding(html, meta$code_folding)
        if (isTRUE(meta$number_sections))
          html <- .reprex.apply_number_sections(html)

        output <- sub("\\\\.(Rmd|qmd)$", ".html", input, ignore.case = TRUE)
        writeLines(html, output)

        unlink(fig_dir, recursive = TRUE)
        knitr::knit_meta(clean = TRUE)

        # Display via viewer — make path absolute for VFS resolution
        if (!startsWith(output, "/")) output <- file.path(getwd(), output)
        v <- getOption("viewer")
        if (is.function(v)) v(output)
        invisible(output)
      }

      .reprex.install_shim <- function() {
        if ("rmarkdown" %in% loadedNamespaces()) {
          tryCatch(
            utils::assignInNamespace("render", .reprex.render, ns = "rmarkdown"),
            error = function(e) message("Note: could not shim rmarkdown::render: ", e$message)
          )
        }
        if ("quarto" %in% loadedNamespaces()) {
          tryCatch(
            utils::assignInNamespace("quarto_render", .reprex.render, ns = "quarto"),
            error = function(e) message("Note: could not shim quarto::quarto_render: ", e$message)
          )
        }
      }

      # Lazy installation: shim installs when rmarkdown or quarto attaches
      setHook(packageEvent("rmarkdown", "attach"), function(...) .reprex.install_shim())
      setHook(packageEvent("quarto", "attach"), function(...) .reprex.install_shim())

      # Handle case where packages are already loaded
      .reprex.install_shim()
    `);

    isReady = true;

    // Start output loop
    startOutputLoop();

    return webR;
    
  } catch (error) {
    console.error('WebR initialization failed:', error);
    handlers?.error?.('WebR initialization failed: ' + error.message);
    throw error;
  }
}

/**
 * Output loop - processes all WebR output messages
 */
async function startOutputLoop() {
  if (outputLoopRunning) return;
  outputLoopRunning = true;

  try {
    for (;;) {
      const output = await webR.read();
      
      switch (output.type) {
        case 'stdout':
          handlers?.stdout?.(output.data);
          break;
          
        case 'stderr':
          handlers?.stderr?.(output.data);
          break;
          
        case 'prompt':
          // Before showing prompt, flush any pending plot
          flushPendingPlot();
          
          handlers?.prompt?.(output.data);
          handlers?.sessionRefresh?.();
          break;
          
        case 'canvas':
          handleCanvasOutput(output);
          break;
          
        case 'pager':
          await handlePagerOutput(output);
          break;
          
        case 'view':
          handlers?.view?.(output.data.data, output.data.title);
          break;
          
        case 'browse':
          // Defer to next tick — browse messages arrive while R is still
          // executing, and handleBrowseOutput needs webR.FS.readFile which
          // requires the worker. Deferring lets R finish first.
          { const browseMsg = output;
            setTimeout(() => handleBrowseOutput(browseMsg), 0); }
          break;
          
        case 'closed':
          handlers?.closed?.();
          return;
          
        default:
          // proxy update and other
          console.log('unhandled webR message type:', output.type, output.data)
          break;
      }
    }
  } catch (error) {
    console.error('Output loop error:', error);
    handlers?.error?.('Output loop error: ' + error.message);
    outputLoopRunning = false;
  }
}

/**
 * Handle canvas (plot) output - accumulate slices
 */
function handleCanvasOutput(msg) {
  if (msg.data.event === 'canvasNewPage') {
    // New plot starting - flush any previous plot first
    flushPendingPlot();
    
    // Reset state for new plot
    currentPlotCanvas = null;
    currentPlotCtx = null;
    plotPending = false;
    
  } else if (msg.data.event === 'canvasImage') {
    const width = msg.data.image.width;
    const height = msg.data.image.height;
    
    // Create canvas on first slice
    if (!currentPlotCanvas) {
      currentPlotCanvas = document.createElement('canvas');
      currentPlotCanvas.width = width;
      currentPlotCanvas.height = height;
      currentPlotCtx = currentPlotCanvas.getContext('2d');
    }
    
    // Draw this slice (accumulates on the canvas)
    currentPlotCtx.drawImage(msg.data.image, 0, 0);
    
    // Mark that we have pending plot data
    plotPending = true;
  }
}

/**
 * Flush pending plot to handler
 * Called when R returns to prompt (plot is complete)
 */
function flushPendingPlot() {
  if (!plotPending || !currentPlotCanvas) {
    return;
  }
  
  const dataUrl = currentPlotCanvas.toDataURL();
  const width = currentPlotCanvas.width;
  const height = currentPlotCanvas.height;
  
  handlers?.plot?.(dataUrl, width, height);
  
  // Reset state
  plotPending = false;
  // Keep canvas around in case of canvasNewPage without new slices
}

/**
 * Handle pager output (help pages, etc.)
 */
async function handlePagerOutput(msg) {
  try {
    const content = await webR.FS.readFile(msg.data.path);
    const text = new TextDecoder('utf-8').decode(content);
    
    handlers?.pager?.(text);
    
    if (msg.data.deleteFile) {
      await webR.FS.unlink(msg.data.path);
    }
  } catch (error) {
    handlers?.error?.('Pager error: ' + error.message);
  }
}

/**
 * Handle browse output (HTML widgets)
 */
async function handleBrowseOutput(msg) {
  const url = msg.data.url;
  
  try {
    const content = await webR.FS.readFile(url);
    let html = new TextDecoder('utf-8').decode(content);
    const root = url.split('/').slice(0, -1).join('/');
    
    // Inline JavaScript files
    const jsRegex = /<script[^>]*src=["']([^"']+\.js)["'][^>]*><\/script>/g;
    const jsMatches = [...html.matchAll(jsRegex)];
    
    for (const match of jsMatches) {
      // Skip external URLs and data URIs — only inline VFS paths
      if (/^https?:\/\/|^data:/.test(match[1])) continue;
      try {
        const jsPath = root + '/' + match[1];
        const jsFile = await webR.FS.readFile(jsPath);
        const jsBase64 = bufferToBase64(jsFile);
        const dataUrl = 'data:text/javascript;base64,' + jsBase64;
        html = html.replace(match[0], `<script type="text/javascript" src="${dataUrl}"></script>`);
      } catch (e) {
        console.warn('Could not load JS:', match[1]);
        html = html.replace(match[0], `<!-- JS missing: ${match[1]} -->`);
      }
    }

    // Inline CSS files
    const cssRegex = /<link[^>]*href=["']([^"']+\.css)["'][^>]*>/g;
    const cssMatches = [...html.matchAll(cssRegex)];

    for (const match of cssMatches) {
      // Skip external URLs and data URIs — only inline VFS paths
      if (/^https?:\/\/|^data:/.test(match[1])) continue;
      try {
        const cssPath = root + '/' + match[1];
        const cssFile = await webR.FS.readFile(cssPath);
        const cssBase64 = bufferToBase64(cssFile);
        const dataUrl = 'data:text/css;base64,' + cssBase64;
        html = html.replace(match[0], `<link rel="stylesheet" href="${dataUrl}"/>`);
      } catch (e) {
        console.warn('Could not load CSS:', match[1]);
        html = html.replace(match[0], `<!-- CSS missing: ${match[1]} -->`);
      }
    }
    
    handlers?.html?.(html);

  } catch (error) {
    handlers?.error?.('HTML widget error: ' + error.message);
  }
}

/**
 * Convert buffer to base64
 */
function bufferToBase64(buffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

// ============ Session State Functions ============

/**
 * Get objects in the global environment
 * @returns {Promise<Array<{name: string, class: string}>>}
 */
export async function getEnvironmentObjects() {
  if (!webR || !isReady) return [];
  
  try {
    const result = await webR.evalR(`
      local({
        objs <- ls(envir = .GlobalEnv)
        objs <- objs[objs != "reprex"]
        if (length(objs) == 0) {
          list(names = character(0), classes = character(0))
        } else {
          classes <- sapply(objs, function(x) {
            paste(class(get(x, envir = .GlobalEnv)), collapse = ", ")
          })
          list(names = objs, classes = unname(classes))
        }
      })
    `);
    
    const data = await result.toJs();
    
    if (data && data.values) {
      const names = data.values[0]?.values || [];
      const classes = data.values[1]?.values || [];
      
      return names.map((name, i) => ({
        name: name,
        class: classes[i] || 'unknown'
      }));
    }
    
    return [];
  } catch (error) {
    console.error('Error getting environment objects:', error);
    return [];
  }
}

/**
 * Get loaded packages
 * @returns {Promise<Array<{package: string, title: string, version: string}>>}
 */
export async function getLoadedPackages() {
  if (!webR || !isReady) return [];
  
  try {
    const result = await webR.evalR(`
      local({
        pkgs <- .packages()
        info <- lapply(pkgs, function(p) {
          desc <- tryCatch(
            packageDescription(p),
            error = function(e) list(Title = "", Version = "")
          )
          list(
            package = p,
            title = if (is.null(desc$Title)) "" else as.character(desc$Title),
            version = if (is.null(desc$Version)) "" else as.character(desc$Version)
          )
        })
        list(
          packages = sapply(info, function(x) x$package),
          titles = sapply(info, function(x) x$title),
          versions = sapply(info, function(x) x$version)
        )
      })
    `);
    
    const data = await result.toJs();
    
    if (data && data.values) {
      const packages = data.values[0]?.values || [];
      const titles = data.values[1]?.values || [];
      const versions = data.values[2]?.values || [];
      
      return packages.map((pkg, i) => ({
        package: pkg,
        title: titles[i] || '',
        version: versions[i] || ''
      }));
    }
    
    return [];
  } catch (error) {
    console.error('Error getting loaded packages:', error);
    return [];
  }
}

/**
 * Get str() output for an object
 * @param {string} objectName - Name of the object
 * @returns {Promise<string>}
 */
export async function getObjectStr(objectName) {
  if (!webR || !isReady) return 'WebR not available';
  
  try {
    const result = await webR.evalR(`
      paste(utils::capture.output(str(${objectName}, max.level = 2, list.len = 10, vec.len = 3, strict.width = "cut", nchar.max = 50)), collapse = "\\n")
    `);
    
    const output = await result.toJs();
    
    if (output?.values && Array.isArray(output.values)) {
      return output.values[0] || 'Empty result';
    } else if (typeof output === 'string') {
      return output;
    } else {
      return String(output);
    }
  } catch (error) {
    console.error('getObjectStr error:', error);
    return `Error: ${error.message}`;
  }
}

/**
 * Remove an object from the global environment
 * @param {string} objectName - Name of the object to remove
 */
export async function removeObject(objectName) {
  if (!webR || !isReady) return;
  
  try {
    await webR.evalRVoid(`rm("${objectName}", envir = .GlobalEnv)`);
  } catch (error) {
    console.error(`Error removing object ${objectName}:`, error);
    throw error;
  }
}

/**
 * List files in WebR virtual filesystem
 * @param {string} path - Directory path
 * @returns {Promise<Array<{name: string, path: string, isDirectory: boolean, size: number}>>}
 */
export async function listFiles(path = '/home/web_user') {
  if (!webR || !isReady) return [];
  
  try {
    // Use R to list files since webR.FS doesn't have readdir
    const result = await webR.evalR(`
      local({
        path <- "${path}"
        if (!dir.exists(path)) {
          return(list(names = character(0), paths = character(0), isDir = logical(0), sizes = numeric(0)))
        }
        
        files <- list.files(path, all.files = TRUE, full.names = FALSE)
        dirs <- list.dirs(path, full.names = FALSE, recursive = FALSE)
        entries <- unique(c(files, dirs))
        entries <- entries[!entries %in% c(".", "..", "")]
        if (length(entries) == 0) {
          return(list(names = character(0), paths = character(0), isDir = logical(0), sizes = numeric(0)))
        }
        
        fullPaths <- file.path(path, entries)
        isDir <- file.info(fullPaths)$isdir
        sizes <- file.info(fullPaths)$size
        sizes[is.na(sizes)] <- 0
        
        list(
          names = entries,
          paths = fullPaths,
          isDir = isDir,
          sizes = sizes
        )
      })
    `);
    
    const data = await result.toJs();
    
    if (data && data.values) {
      const names = data.values[0]?.values || [];
      const paths = data.values[1]?.values || [];
      const isDir = data.values[2]?.values || [];
      const sizes = data.values[3]?.values || [];
      
      return names.map((name, i) => ({
        name: name,
        path: paths[i] || `${path}/${name}`,
        isDirectory: !!isDir[i],
        size: sizes[i] || 0
      }));
    }
    
    return [];
  } catch (error) {
    console.error('Error listing files:', error);
    return [];
  }
}

/**
 * Get full session state (objects, packages, files)
 * @returns {Promise<{objects: Array, packages: Array, files: Array}>}
 */
export async function getSessionState() {
  const [objects, packages, files] = await Promise.all([
    getEnvironmentObjects(),
    getLoadedPackages(),
    listFiles('/home/web_user')
  ]);
  
  return { objects, packages, files };
}

// ============ Completion Functions ============

/**
 * Safely quote a JS string for use in R code.
 */
function _rString(str) {
  const escaped = str
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n');
  return `"${escaped}"`;
}

/**
 * General completions for a line of R code.
 * Uses evalR (silent) — does not go through the output loop.
 */
export async function rComplete(line, cursorCol) {
  if (!webR || !isReady) return null;
  const result = await webR.evalR(
    `.reprex.complete(${_rString(line)}, ${cursorCol}L)`
  );
  return result.toJs();
}

/**
 * Get function signature (name, args, signature string).
 */
export async function rSignature(fnName) {
  if (!webR || !isReady) return null;
  const result = await webR.evalR(
    `.reprex.signature(${_rString(fnName)})`
  );
  return result.toJs();
}

/**
 * Get rich exports for a package namespace.
 */
export async function rPkgExports(pkgName) {
  if (!webR || !isReady) return null;
  const result = await webR.evalR(
    `.reprex.pkg_exports(${_rString(pkgName)})`
  );
  return result.toJs();
}

/**
 * Get member completions for an object ($ @ [[).
 */
export async function rMembers(objName) {
  if (!webR || !isReady) return null;
  const result = await webR.evalR(
    `.reprex.members(${_rString(objName)})`
  );
  return result.toJs();
}

// ============ Core Exports ============

/**
 * Interrupt R execution
 */
export function interruptR() {
  if (webR) {
    webR.interrupt();
  }
}

/**
 * Get the WebR instance
 */
export function getWebR() {
  return webR;
}

/**
 * Check if WebR is ready
 */
export function isWebRReady() {
  return isReady;
}

/**
 * Execute R code (for standalone mode)
 */
export function executeR(code) {
  if (!isReady || !webR) {
    throw new Error('WebR not ready');
  }
  webR.writeConsole(code);
}