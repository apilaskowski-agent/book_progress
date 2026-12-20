"""
Unit tests for docs/books.json schema validation, local cover assets, and static frontend hooks.
"""

import json
import os
import tempfile
import unittest

from src.models import BOOKS_PATH, DOCS_DIR, Book, format_duration, is_valid_isbn, load_books, save_books


class TestBooksSchema(unittest.TestCase):
    def test_production_books_json_and_local_covers(self):
        """Verify docs/books.json validates cleanly and all referenced local covers exist."""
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

        for b in books:
            if b.cover_url and not b.cover_url.startswith(("http://", "https://")):
                cover_file = os.path.join(DOCS_DIR, b.cover_url)
                self.assertTrue(os.path.isfile(cover_file), f"Missing local cover file for '{b.id}': {cover_file}")
                self.assertGreater(os.path.getsize(cover_file), 1000)
                with open(cover_file, "rb") as cf:
                    self.assertNotIn(
                        b"Exif\x00\x00",
                        cf.read(65536),
                        f"Cover '{b.cover_url}' contains unstripped EXIF metadata",
                    )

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

        for filename in ("index.html", "style.css", "app.js", "favicon.svg", "books.json"):
            full_path = os.path.join(DOCS_DIR, filename)
            self.assertTrue(os.path.isfile(full_path), f"Missing docs/{filename}")
            self.assertGreater(os.path.getsize(full_path), 200)

        with open(os.path.join(DOCS_DIR, "index.html"), "r", encoding="utf-8") as f:
            html = f.read()

        for hook in (
            'href="favicon.svg"',
            'id="kpi-books"',
            'id="kpi-pages"',
            'id="kpi-audio"',
            'id="kpi-words"',
            'id="last-updated"',
            'id="theme-toggle"',
            'id="yearly-sections-container"',
            'id="cumulativeChart"',
            'id="monthlyChart"',
            'id="genreChart"',
            'id="formatChart"',
            'id="languageChart"',
        ):
            self.assertIn(hook, html)

        self.assertNotIn("currently-reading-section", html)

        with open(os.path.join(DOCS_DIR, "app.js"), "r", encoding="utf-8") as f:
            js = f.read()
        self.assertIn("fetch('books.json')", js)
        self.assertNotIn("data.json", js)
        self.assertIn("encodeURIComponent(", js)
        self.assertIn("coverImg.src = b.cover_url || FALLBACK_COVER;", js)
        self.assertIn("function buildTimeAxisSpec(", js)
        self.assertIn("afterBuildTicks:", js)
        self.assertIn("cubicInterpolationMode: 'monotone'", js)


if __name__ == "__main__":
    unittest.main()
