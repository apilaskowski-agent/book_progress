# Agent Guidelines & Architecture Invariants

For project overview, directory layout, and CLI examples, see [README.md](README.md). This document defines strict invariants and execution rules for AI agents working in `book_progress`.

---

## 1. Architectural Invariants (Zero-Build)

1. **Single Source of Truth (`docs/books.json`)**:
   - `docs/books.json` is the only database file in the repository and tracks **completed** books and audiobooks only.
   - Do **not** reintroduce `data/books.json`, `docs/data.json`, `build.py`, `src/builder.py`, or `src/analyzer.py`. Client-side analytics run directly in `docs/app.js`.
2. **Persisted Schema (`src/models.py`)**:
   - Allowed keys per entry: `id`, `title`, `author`, `format` (`"book" | "audiobook"`), `isbn`, `start_date`, `end_date`, `pages`, `word_count`, `audio_length_minutes`, `language`, `rating`, `genres`, `cover_url`, `notes`.
   - Never persist computed view properties (such as `duration_days`, `pace`, or `audio_duration_formatted`) into `docs/books.json` — `load_books()` strictly rejects unknown keys.
   - `start_date` and `end_date` (`YYYY-MM-DD`, `end_date >= start_date`) are required on every record.
   - Print books (`format: "book"`) require `pages > 0` or `word_count > 0` (preferably both) and `audio_length_minutes: null`.
   - Audiobooks (`format: "audiobook"`) require `audio_length_minutes > 0` and `pages: null`.
3. **Local Cover Caching (`docs/covers/<id>.jpg`)**:
   - Store cover thumbnails locally under `docs/covers/<id>.jpg` and reference them via relative path `"covers/<id>.jpg"` in `cover_url` so third-party hotlinks cannot break.
4. **Offline Deterministic Tests (`tests/`)**:
   - Unit tests must never make live network requests. Mock external HTTP calls in `tests/test_add_book.py`.

---

## 2. Mandatory Execution Boundaries & Git Workflow

1. **Docker Sandbox Runner**:
   - Never execute commands or Python scripts directly on the host. Always wrap commands with `sandbox-run`:
     ```bash
     sandbox-run python3 -m unittest discover -s tests -v
     ```
2. **Git Identity**:
   - Authenticate strictly as `apilaskowski-agent` via `/run/agent-git/id_ed25519`:
     ```bash
     export GIT_SSH_COMMAND="ssh -i /run/agent-git/id_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null"
     ```
3. **Remotes & Pull Requests**:
   - `origin`: `git@github.com:apilaskowski-agent/book_progress.git` (agent fork)
   - `upstream`: `git@github.com:apilaskowski/book_progress.git` (parent repo)
   - Always `git fetch upstream main`, verify prior PRs/branches are merged/closed before starting, branch off updated `main`, push topic branches to `origin`, and open PRs against `upstream:main` mentioning `@apilaskowski`.
