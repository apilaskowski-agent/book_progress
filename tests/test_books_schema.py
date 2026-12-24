"""
Unit tests for docs/books.json schema validation, local cover assets, and static frontend hooks.
"""

import json
import os
import tempfile
import unittest

from src.models import (
    BOOKS_PATH,
    DOCS_DIR,
    KASIA_BOOKS_PATH,
    READER_PATHS,
    Book,
    format_duration,
    is_valid_isbn,
    load_books,
    resolve_books_path,
    save_books,
)


class TestBooksSchema(unittest.TestCase):
    def _assert_local_covers_valid(self, books, source_label: str) -> None:
        for b in books:
            if b.cover_url and not b.cover_url.startswith(("http://", "https://")):
                cover_file = os.path.join(DOCS_DIR, b.cover_url)
                self.assertTrue(
                    os.path.isfile(cover_file),
                    f"Missing local cover file for '{b.id}' ({source_label}): {cover_file}",
                )
                self.assertGreater(os.path.getsize(cover_file), 1000)
                with open(cover_file, "rb") as cf:
                    self.assertNotIn(
                        b"Exif\x00\x00",
                        cf.read(65536),
                        f"Cover '{b.cover_url}' contains unstripped EXIF metadata",
                    )

    def test_production_books_json_and_local_covers(self):
        """Verify all reader JSON files validate cleanly and all referenced local covers exist without EXIF."""
        books = load_books(BOOKS_PATH)
        self.assertGreaterEqual(len(books), 3)

        by_id = {b.id: b for b in books}
        self.assertIn("this-inevitable-ruin", by_id)
        self.assertIn("prince-caspian", by_id)
        self.assertIn("dzieci-ruiny", by_id)

        for book_id in ("this-inevitable-ruin", "dzieci-ruiny"):
            b = by_id[book_id]
            self.assertIsNotNone(b.pages)
            self.assertIsNotNone(b.word_count)
            self.assertIsNotNone(b.isbn)

        kasia_books = load_books(KASIA_BOOKS_PATH)
        self.assertGreaterEqual(len(kasia_books), 1)
        self.assertIn("osiedle-marzen", {b.id for b in kasia_books})

        for reader_key, json_path in READER_PATHS.items():
            reader_books = load_books(json_path)
            self._assert_local_covers_valid(reader_books, reader_key)

    def test_resolve_books_path(self):
        self.assertEqual(resolve_books_path(), BOOKS_PATH)
        self.assertEqual(resolve_books_path("artur"), BOOKS_PATH)
        self.assertEqual(resolve_books_path("Kasia"), KASIA_BOOKS_PATH)
        self.assertEqual(resolve_books_path("kasia", data_path="/tmp/custom.json"), "/tmp/custom.json")
        with self.assertRaises(ValueError):
            resolve_books_path("unknown-reader")

    def test_isbn_validation(self):
        self.assertTrue(is_valid_isbn("978-83-8408-046-7"))
        self.assertTrue(is_valid_isbn("979-8-217-19004-1"))
        self.assertTrue(is_valid_isbn("0-306-40615-2"))
        self.assertTrue(is_valid_isbn("080442957X"))
        self.assertFalse(is_valid_isbn("12345"))
        self.assertFalse(is_valid_isbn("978-INVALID-ISBN"))

    def test_duration_and_formatting(self):
        b = Book(
            id="sample",
            title="Sample",
            author="Author",
            format="audiobook",
            start_date="2026-11-19",
            end_date="2026-12-15",
            audio_length_minutes=280,
        )
        b.validate()
        self.assertEqual(b.duration_days, 27)
        self.assertEqual(b.audio_duration_formatted, "4h 40m")
        self.assertEqual(format_duration(360), "6h")
        self.assertEqual(format_duration(45), "45m")
        self.assertIsNone(format_duration(None))

    def test_validation_rejects_invalid_records(self):
        base = dict(
            id="b1",
            title="Title",
            author="Author",
            format="book",
            start_date="2026-05-10",
            end_date="2026-05-20",
            pages=300,
        )

        # End date before start date
        with self.assertRaises(ValueError):
            Book(**{**base, "end_date": "2026-05-01"}).validate()

        # Non-zero-padded ISO dates must be rejected
        with self.assertRaises(ValueError):
            Book(**{**base, "start_date": "2026-5-10"}).validate()
        with self.assertRaises(ValueError):
            Book(**{**base, "end_date": "2026-05-9"}).validate()

        # Print book with neither pages nor word_count
        with self.assertRaises(ValueError):
            Book(**{**base, "pages": None, "word_count": None}).validate()

        # Print book setting audio_length_minutes
        with self.assertRaises(ValueError):
            Book(**{**base, "audio_length_minutes": 120}).validate()

        # Audiobook setting pages
        with self.assertRaises(ValueError):
            Book(**{**base, "format": "audiobook", "audio_length_minutes": 120}).validate()

        # Invalid ISBN
        with self.assertRaises(ValueError):
            Book(**{**base, "isbn": "bad-isbn"}).validate()

        # Out-of-range rating
        with self.assertRaises(ValueError):
            Book(**{**base, "rating": 6.0}).validate()

    def test_rejects_duplicate_ids_and_unknown_fields(self):
        b1 = Book(
            id="dup",
            title="Book A",
            author="Author",
            format="book",
            start_date="2026-01-01",
            end_date="2026-01-05",
            pages=200,
        )
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "books.json")
            with self.assertRaises(ValueError):
                save_books([b1, b1], path)

            with open(path, "w", encoding="utf-8") as f:
                json.dump([{**b1.to_record(), "unexpected_computed_field": 123}], f)
            with self.assertRaises(ValueError):
                load_books(path)

    def test_static_frontend_assets_integrity(self):
        """Ensure zero-build static files exist, contain required hooks, and have no legacy build artifacts."""
        self.assertFalse(os.path.exists(os.path.join(DOCS_DIR, "data.json")))

        for filename in ("index.html", "style.css", "app.js", "favicon.svg", "books.json", "books-kasia.json"):
            full_path = os.path.join(DOCS_DIR, filename)
            self.assertTrue(os.path.isfile(full_path), f"Missing docs/{filename}")
            self.assertGreater(os.path.getsize(full_path), 200)

        with open(os.path.join(DOCS_DIR, "index.html"), "r", encoding="utf-8") as f:
            html = f.read()

        for hook in (
            'href="favicon.svg"',
            'href="style.css?v=',
            'src="app.js?v=',
            'id="reader-switcher"',
            'data-reader="artur"',
            'data-reader="kasia"',
            'data-reader="compare"',
            'id="logo-subtitle"',
            'id="active-data-file"',
            'id="reader-dashboard-view"',
            'id="kpi-books"',
            'id="kpi-books-sub"',
            'id="kpi-pages"',
            'id="kpi-pages-sub"',
            'id="kpi-audio"',
            'id="kpi-audio-sub"',
            'id="kpi-words"',
            'id="kpi-words-sub"',
            'id="records-section"',
            'id="book-dna-grid"',
            'id="hall-of-fame-grid"',
            'id="last-updated"',
            'id="theme-toggle"',
            'id="yearly-sections-container"',
            'id="cumulativeChart"',
            'id="monthlyChart"',
            'data-volume-mode="monthly"',
            'data-volume-mode="yearly"',
            'id="authorChart"',
            'data-author-metric="titles"',
            'data-author-metric="words"',
            'data-author-metric="pages"',
            'data-author-metric="hours"',
            'id="genreChart"',
            'id="formatChart"',
            'id="languageChart"',
            'id="compare-view"',
            'id="compare-kpis-grid"',
            'id="compare-breakdown-body"',
            'id="compareYearlyChart"',
            'id="compare-shared-grid"',
        ):
            self.assertIn(hook, html)

        self.assertNotIn("currently-reading-section", html)

        with open(os.path.join(DOCS_DIR, "app.js"), "r", encoding="utf-8") as f:
            js = f.read()
        self.assertIn("'books.json'", js)
        self.assertIn("'books-kasia.json'", js)
        self.assertIn("fetch(reader.file, { cache: 'no-cache' })", js)
        self.assertIn("function resetDashboardOnError(", js)
        self.assertNotIn("data.json", js)
        self.assertIn("encodeURIComponent(", js)
        self.assertIn("coverImg.src = b.cover_url || FALLBACK_COVER;", js)
        self.assertIn("function buildTimeAxisSpec(", js)
        self.assertIn("function buildAlignedDualAxisSpec(", js)
        self.assertIn("function computePersonalRecords(", js)
        self.assertIn("function computeComparison(", js)
        self.assertIn("function renderAuthorChart(", js)
        self.assertIn("function renderCompareChart(", js)
        self.assertIn("DAYS_PER_YEAR = 365.25", js)
        self.assertIn("align: 'start'", js)
        self.assertIn("multiKeyBackground: theme.tooltipBg", js)
        self.assertIn("afterBuildTicks:", js)
        self.assertIn("cubicInterpolationMode: 'monotone'", js)

        # Verify every getElementById('...') in app.js resolves to an actual id="..." in index.html
        import re
        html_ids = set(re.findall(r'id="([^"]+)"', html))
        js_ids = set(re.findall(r"getElementById\('([^']+)'\)", js))
        missing_ids = js_ids - html_ids
        self.assertEqual(missing_ids, set(), f"app.js references missing HTML IDs: {missing_ids}")

        # Verify accordion layout modifiers carry higher specificity than base .accordion-content
        with open(os.path.join(DOCS_DIR, "style.css"), "r", encoding="utf-8") as f:
            css = f.read()
        base_pos = css.index(".accordion-content {")
        for selector in (
            ".accordion-content.charts-grid",
            ".accordion-content.records-content",
            ".accordion-content.compare-breakdown-content",
            ".accordion-content.compare-chart-content",
            ".accordion-content.shared-books-grid",
        ):
            self.assertIn(selector, css)
            self.assertGreater(css.index(selector), base_pos)


if __name__ == "__main__":
    unittest.main()
