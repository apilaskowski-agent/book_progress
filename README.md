# 📚 Book Progress Tracker

[![Validate and Deploy Book Progress Dashboard](https://github.com/apilaskowski/book_progress/actions/workflows/deploy.yml/badge.svg)](https://github.com/apilaskowski/book_progress/actions/workflows/deploy.yml)
[![Live Site](https://img.shields.io/badge/Live%20Dashboard-GitHub%20Pages-blue?style=flat&logo=github)](https://apilaskowski.github.io/book_progress/)

A zero-build personal reading and audiobook tracker hosted statically on **GitHub Pages**.

🔗 **Live Dashboard**: [https://apilaskowski.github.io/book_progress/](https://apilaskowski.github.io/book_progress/)

---

## ✨ Highlights

- **Zero-Build Static Architecture**: `docs/` is 100% self-contained. `docs/app.js` reads `docs/books.json` (or `docs/books-kasia.json`) directly and computes KPIs, uniform daily reading spread, and Chart.js visualizations client-side in `<1 ms` — no build artifacts or duplicated JSON payloads in Git.
- **Multi-Reader & Head-to-Head Switcher**: Toggle between **Artur** (`docs/books.json`, default), **Kasia** (`docs/books-kasia.json`), and a **Compare** tab (`?reader=compare`) for side-by-side reading speed, volume, yearly pace, and shared-book head-to-head comparisons.
- **Print Books & Audiobooks**: Tracks both page counts and word counts for print/e-books alongside duration (`hours & minutes`) for audiobooks, plus ISBNs, languages, ratings, and locally cached cover thumbnails (`docs/covers/`).
- **Interactive Analytics & Personal Records**: All-time yearly & daily averages (till today), Book DNA & Hall-of-Fame superlatives, cumulative dual-axis growth curve, monthly/yearly reading volume toggle, top authors leaderboard & discovery rate, top genres, format split, and language distribution with dark/light theme support.

---

## 📂 Structure

```text
book_progress/
├── .github/workflows/deploy.yml  # CI: schema/unit tests + GitHub Pages deploy
├── docs/                         # Self-contained static web app (published root)
│   ├── books.json                # Default reading history (Artur)
│   ├── books-kasia.json          # Second reader reading history (Kasia)
│   ├── covers/                   # Locally cached cover thumbnails (<id>.jpg)
│   ├── index.html                # Dashboard markup
│   ├── style.css                 # Dark/light theme styles
│   ├── app.js                    # Client-side analytics & Chart.js rendering
│   └── favicon.svg               # Vector SVG icon
├── src/models.py                 # Book dataclass, strict schema validator & JSON I/O
├── scripts/add_book.py           # CLI to resolve ISBN/Open Library metadata & cache covers
└── tests/                        # Offline deterministic schema & CLI unit tests
```

---

## 📖 Adding Completed Books & Audiobooks

Use `scripts/add_book.py` to fetch metadata by ISBN or title/author, cache the cover locally into `docs/covers/`, and update `docs/books.json` (or pass `--reader kasia` to update `docs/books-kasia.json`):

```bash
# Add a completed print book by ISBN with explicit pages, word count, and Polish language
python3 scripts/add_book.py "Dzieci ruiny" --isbn 978-83-8408-046-7 -a "Adrian Tchaikovsky" \
  -p 620 -w 135000 -l Polish --start 2026-11-19 --end 2026-12-15

# Add a completed print book to Kasia's reading history (docs/books-kasia.json)
python3 scripts/add_book.py "Osiedle marzeń" --reader kasia --isbn 978-83-65780-79-9 \
  -a "Wojciech Chmielarz" -p 384 -w 90000 -l Polish --start 2026-11-06 --end 2026-12-02

# Add a completed audiobook
python3 scripts/add_book.py "Prince Caspian" -a "C.S. Lewis" -f audiobook --audio "4h 40m" \
  --start 2026-11-25 --end 2026-11-26

# Record a re-read (auto-increments ID, e.g. dune-2, preserving history)
python3 scripts/add_book.py "Dune" --reread --start 2026-02-01 --end 2026-02-28

# Add from a local book photo (auto-extracts EXIF end date, chains start date, crops & strips GPS/EXIF)
python3 scripts/add_book.py "What if? 2. A co, gdyby?" --isbn 978-83-8015-990-7 -a "Randall Munroe" \
  -p 360 -w 65000 -l Polish --photo IMG_1540.HEIC --crop 0.14,0.10,0.92,0.87 --chain-start

# Preview record without modifying files
python3 scripts/add_book.py --isbn 979-8-217-19004-1 --dry-run
```

### 📸 Photo & Batch Ingestion Workflow

Completed books can be logged directly from smartphone cover photos (single snaps or full yearly batches):

1. **Send Original Files**: Upload cover photos taken on finish day as **Files / Documents** (`.HEIC` / original `.JPG`) so EXIF `DateTimeOriginal` timestamps remain intact.
2. **Automated Extraction**: EXIF capture dates set `end_date`, `start_date` chains automatically from the preceding completed book (`--chain-start`), and edition-specific ISBNs, page counts, and word counts are matched from the cover.
3. **Privacy-Safe Personal Covers**: Each photo is cropped to the cover, resized to `height=450px` (`~30 KB`) in `docs/covers/<id>.jpg`, and stripped of all EXIF/GPS metadata (enforced in CI). See [AGENTS.md](AGENTS.md#3-book-photo--batch-ingestion-procedure) for the full agent batch playbook.

---

## 🧪 Local Preview & Tests

```bash
# Run offline unit & schema validation tests
python3 -m unittest discover -s tests -v

# Preview the static site locally
python3 -m http.server 8000 -d docs
```
