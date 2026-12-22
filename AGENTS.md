# Agent Guidelines & Architecture Invariants

For project overview, directory layout, and CLI examples, see [README.md](README.md). This document defines strict invariants and execution rules for AI agents working in `book_progress`.

---

## 1. Architectural Invariants (Zero-Build)

1. **Reader JSON Sources of Truth (`docs/books.json`, `docs/books-kasia.json`)**:
   - `docs/books.json` (default: `artur`) and `docs/books-kasia.json` (`kasia`, selectable via the header switcher or `?reader=kasia`, and via `--reader kasia` in `scripts/add_book.py`) are the only database files in the repository and track **completed** books and audiobooks only.
   - Do **not** reintroduce `data/books.json`, `docs/data.json`, `build.py`, `src/builder.py`, or `src/analyzer.py`. Client-side analytics run directly in `docs/app.js`.
2. **Persisted Schema (`src/models.py`)**:
   - Allowed keys per entry: `id`, `title`, `author`, `format` (`"book" | "audiobook"`), `isbn`, `start_date`, `end_date`, `pages`, `word_count`, `audio_length_minutes`, `language`, `rating`, `genres`, `cover_url`, `notes`.
   - Never persist computed view properties (such as `duration_days`, `pace`, or `audio_duration_formatted`) into `docs/books.json` — `load_books()` strictly rejects unknown keys.
   - `start_date` and `end_date` (`YYYY-MM-DD`, `end_date >= start_date`) are required on every record.
   - Print books (`format: "book"`) require `pages > 0` or `word_count > 0` (preferably both) and `audio_length_minutes: null`.
   - Audiobooks (`format: "audiobook"`) require `audio_length_minutes > 0` and `pages: null`.
3. **Local Cover Caching (`docs/covers/<id>.jpg`)**:
   - Store cover thumbnails locally under `docs/covers/<id>.jpg` and reference them via relative path `"covers/<id>.jpg"` in `cover_url` so third-party hotlinks cannot break.
   - Every local cover must have **all EXIF/GPS metadata stripped** (`tests/test_books_schema.py` asserts zero `Exif\x00\x00` headers across `docs/covers/`).
4. **Offline Deterministic Tests & Stdlib-Only CI (`tests/`)**:
   - `.github/workflows/deploy.yml` runs on **pure stdlib Python 3.11** (no `pip install`). Never add top-level third-party imports (`PIL`, `pillow_heif`, etc.) to `src/` or `scripts/`; keep image-processing imports lazy inside `--photo` helpers.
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

---

## 3. Book Photo & Batch Ingestion Procedure

When the user drops a single cover photo or a multi-book photo batch (e.g., via Telegram):

1. **Require Original Files (Preserve EXIF & Never Commit Raw Photos)**:
   - Ask the user to send photos as **Telegram Files / Documents** (`.HEIC` / original `.JPG`) or a `.zip` — *not* compressed Telegram Photos (`photo_*.jpg`), which strip EXIF `DateTimeOriginal` timestamps and `IMG_XXXX` camera-roll filenames.
   - Keep raw uploads strictly in workspace scratch (`uploads/`) outside this public repo; raw phone photos are 2–5 MB each and contain embedded GPS coordinates.
2. **Extract Finish Dates & Chain Reading Windows**:
   - Photos are taken upon **finishing** each book (`end_date` = EXIF `DateTimeOriginal`, parsed via pure-stdlib `extract_photo_exif_date()` in `scripts/add_book.py`).
   - Chain consecutive reads using `start_date = min(end_date, prev_end_date + 1 day)` (`--chain-start`), clamping same-day finishes so `end_date >= start_date` always holds.
   - If a batch mixes `.HEIC` files with occasional EXIF-less camera-roll `.JPG` snaps, sort by sequential `IMG_XXXX` number to bracket/interpolate missing dates between neighboring EXIF timestamps, and flag interpolated dates for user confirmation.
   - *(Note: If the user sends compressed photos in reverse/gallery selection order without EXIF, inspect sequence clues such as multi-book series order and confirm explicit dates before committing.)*
3. **Batch Visual Inspection via Contact Sheets**:
   - For batches (`>5` photos), use `/app/workspace/.venv/bin/python` (`Pillow` + `pillow-heif`) to render numbered `5×2` contact sheets (10 books/sheet labeled with `#seq`, `IMG_XXXX`, and EXIF date) into scratch space and inspect the contact sheets at high resolution instead of reading dozens of 12 MP images individually.
   - Watch for **naked hardcovers** photographed with dust jackets removed (foil emblems or hidden quotes on cloth boards, e.g., Rebis *Kroniki Diuny*, Ace *Dungeon Crawler Carl*, *Cormoran Strike*) and **omnibus internal half-title pages** (log the standalone sub-book's page/word count when only one work from an omnibus was read).
4. **Parallel Edition Lookup & Single Consolidated Review**:
   - Resolve exact edition ISBN-13/10 (matching visible publisher logo, cover art, language, and binding), page count, estimated word count, genres, and translator/edition notes in parallel.
   - Send **one compact chronological review table** to the user before opening a PR, asking *only* about ambiguous items (unknown naked hardcovers, missing/interpolated dates, or edition ambiguities).
5. **Per-Cover Framing, Visual QA & EXIF/GPS Stripping**:
   - Crop and resize each user photo into `docs/covers/<id>.jpg` (`process_local_photo_cover()` / `--photo` + `--crop x1,y1,x2,y2`: `ImageOps.exif_transpose`, `max_height=450`, copied into a fresh `Image.new("RGB", ...)` buffer, JPEG `quality=85`, `~25–45 KB`) so **100% of EXIF, GPS, and ICC metadata is stripped**.
   - Render a single cropped-covers verification sheet of all final thumbnails, inspect it visually, and fine-tune any crop boxes that clip title text or expose fingers/clutter.
   - Keep entries in `docs/books.json` sorted chronologically (`(end_date, start_date, id)`) and run `sandbox-run python3 -m unittest discover -s tests -v` on system stdlib Python before pushing.
