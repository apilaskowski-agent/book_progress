# Book Progress Tracker & Reading Analytics — Agent Guidelines & System Architecture

This document provides system architecture, data models, CLI tooling guides, and operating rules for AI agents working in this repository.

---

## 1. System Overview & Core Purpose

* **Repository:** [book_progress](https://github.com/apilaskowski/book_progress)
* **Author / Owner:** Artur Laskowski ([@apilaskowski](https://github.com/apilaskowski))
* **Live Dashboard:** [https://apilaskowski.github.io/book_progress/](https://apilaskowski.github.io/book_progress/)
* **Purpose:** A personal reading and audiobook tracker with interactive statistics, hosted 100% statically on GitHub Pages.
* **Key Capabilities:**
  * Tracks print books, e-books (pages and word counts), and audiobooks (hours and minutes).
  * Git-backed JSON database (`data/books.json`) with zero server or database maintenance costs.
  * Interactive charts: cumulative growth curves, monthly reading volumes (with uniform daily spread), top genres, format breakdown, and reading velocity.
  * Foldable, responsive UI with dark/light mode toggle.

---

## 2. Directory Structure & Architecture

```text
book_progress/
├── .github/workflows/
│   └── deploy.yml             # CI/CD: Automated tests & GitHub Pages deployment
├── data/
│   └── books.json             # Primary Git-backed reading database
├── docs/                      # Static web app published to GitHub Pages (gh-pages)
│   ├── index.html             # Dashboard markup, KPI cards, and chart containers
│   ├── style.css              # Dark/light responsive theme variables & animations
│   ├── app.js                 # Chart.js integration, filtering, & card folding
│   ├── favicon.svg            # Scalable vector SVG favicon & Apple touch icon
│   └── data.json              # Pre-computed analytics payload emitted by build.py
├── src/
│   ├── __init__.py
│   ├── models.py              # Book data models, schema validation, and pace math
│   ├── analyzer.py            # Aggregations, daily timeline spread, and yearly stats
│   └── builder.py             # Static site compiler that writes docs/data.json
├── scripts/
│   └── add_book.py            # CLI helper to query Open Library & append books
├── tests/                     # 17 automated unit tests
│   ├── test_books_schema.py   # Schema validation & math tests
│   ├── test_site_builder.py   # Build pipeline & frontend asset verification
│   └── test_add_book.py       # Metadata fetcher & CLI unit tests
├── build.py                   # Top-level build entrypoint
├── README.md                  # Project overview & CLI usage guide
└── AGENTS.md                  # This document
```

---

## 3. Data Model & Analytics Specification

### A. Books Schema (`data/books.json`)
Each book record contains:
* `id` *(string)*: Unique slug (e.g. `"dune"`, `"clean-code"`). For re-reads, append an incremented suffix (e.g. `"dune-2"`).
* `title` *(string)* & `author` *(string)*: Book metadata.
* `format` *(string)*: `"book"` (print/e-book) or `"audiobook"`.
* `status` *(string)*: `"reading"`, `"finished"`, or `"abandoned"`.
* `start_date` *(YYYY-MM-DD)* & `end_date` *(YYYY-MM-DD or null)*.
* Volume metrics:
  * For print/e-books: `pages` *(integer)* and optional `word_count` *(integer)*.
  * For audiobooks: `audio_length_minutes` *(integer)* and `audio_duration_formatted` *(string, e.g. `"8h 44m"`)*.
* `language` *(string)*: e.g. `"English"`, `"Polish"`.
* `rating` *(float 1.0–5.0 or null)*.
* `genres` *(list of strings)*: Normalized genre categories.
* `cover_url` *(string or null)*: URL to Open Library or custom cover image.
* `notes` *(string or null)*.

### B. Monthly Spread & Aggregation Model
* Reading volume is distributed evenly across each day of the reading duration ($\text{start\_date}$ to $\text{end\_date}$) rather than lumped onto the completion date. This produces accurate, smooth monthly reading volume graphs.

---

## 4. CLI Tooling: Adding Books

The repository includes a CLI tool (`scripts/add_book.py`) that queries the Open Library API to auto-fill covers, page counts, word counts, and genres:

```bash
# Add a print/e-book currently reading with word count:
sandbox-run python3 scripts/add_book.py "Demon in White" -a "Christopher Ruocchio" -w 275000 -l English --build

# Add a finished audiobook:
sandbox-run python3 scripts/add_book.py "Born a Crime" -a "Trevor Noah" -f audiobook --audio "8h 44m" -s finished --start "2025-10-01" --end "2025-10-15" -r 5.0 --build

# Record a re-read of an existing book:
sandbox-run python3 scripts/add_book.py "Dune" --reread --start 2026-02-01 --end 2026-02-28 --build

# Dry run (preview metadata without modifying data/books.json):
sandbox-run python3 scripts/add_book.py "Project Hail Mary" --dry-run
```

---

## 5. Development & Testing Commands

All commands must run inside the Docker sandbox:

```bash
# 1. Run all unit tests (17 tests)
sandbox-run python3 -m unittest discover tests -v

# 2. Build dashboard and recompile docs/data.json
sandbox-run python3 build.py

# 3. Check git status
sandbox-run git status
```

---

## 6. Mandatory Agent Execution Boundaries & Remotes

Every agent operating in this repository must strictly follow these rules:

1. **Docker Sandbox Runner:**
   * NEVER run scripts directly on the host system.
   * ALWAYS use `sandbox-run <command>`.
2. **Git Identity:**
   * Authenticate strictly as `apilaskowski-agent` using `/run/agent-git/id_ed25519`.
   * SSH command:
     ```bash
     export GIT_SSH_COMMAND="ssh -i /run/agent-git/id_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null"
     ```
3. **Remote Layout & Fork Workflow:**
   * `origin`: `git@github.com:apilaskowski-agent/book_progress.git` (Agent Fork)
   * `upstream`: `git@github.com:apilaskowski/book_progress.git` (Parent Repo)
   * Push topic branches to `origin <branch>`.
   * Open Pull Requests against `upstream:main`.
   * **ALWAYS assign or mention `@apilaskowski`** on all PRs.
