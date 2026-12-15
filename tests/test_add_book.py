"""
Offline, deterministic unit tests for scripts/add_book.py (zero network calls).
"""

import io
import os
import tempfile
import unittest
from unittest.mock import patch

from scripts.add_book import (
    add_or_update_book,
    cache_cover_image,
    fetch_open_library_metadata,
    parse_audio_duration,
    slugify,
)
from src.models import load_books


class TestAddBook(unittest.TestCase):
    def test_slugify_unicode_and_polish_diacritics(self):
        self.assertEqual(slugify("Dzieci ruiny"), "dzieci-ruiny")
        self.assertEqual(slugify("Łódź & Żółć: Część 2!"), "lodz-zolc-czesc-2")
        self.assertEqual(slugify("  Spaces   And -- Dashes  "), "spaces-and-dashes")

    def test_parse_audio_duration(self):
        self.assertEqual(parse_audio_duration("16h 10m"), 970)
        self.assertEqual(parse_audio_duration("8.5h"), 510)
        self.assertEqual(parse_audio_duration("450m"), 450)
        self.assertEqual(parse_audio_duration("280"), 280)
        self.assertIsNone(parse_audio_duration(""))
        self.assertIsNone(parse_audio_duration("invalid"))

    @patch("scripts.add_book._get_json")
    def test_fetch_metadata_by_isbn_and_fallback(self, mock_get_json):
        mock_get_json.return_value = {
            "ISBN:9788384080467": {
                "title": "Dzieci ruiny",
                "authors": [{"name": "Adrian Tchaikovsky"}],
                "number_of_pages": 620,
                "cover": {"medium": "https://example.com/cover.jpg"},
                "subjects": [{"name": "Sci-Fi"}, {"name": "Space Opera"}],
            }
        }
        meta = fetch_open_library_metadata(isbn="978-83-8408-046-7")
        self.assertEqual(meta["title"], "Dzieci ruiny")
        self.assertEqual(meta["author"], "Adrian Tchaikovsky")
        self.assertEqual(meta["pages"], 620)
        self.assertEqual(meta["cover_url"], "https://example.com/cover.jpg")
        self.assertEqual(meta["genres"], ["Sci-Fi", "Space Opera"])

    @patch("urllib.request.urlopen")
    def test_cache_cover_image_downloads_locally(self, mock_urlopen):
        mock_resp = io.BytesIO(b"\xff\xd8\xff\xe0fake-jpeg-bytes")
        mock_resp.__enter__ = lambda s: s
        mock_resp.__exit__ = lambda s, *args: None
        mock_urlopen.return_value = mock_resp

        with tempfile.TemporaryDirectory() as tmp:
            books_path = os.path.join(tmp, "books.json")
            rel = cache_cover_image("https://example.com/test.jpg", "my-book", books_path)
            self.assertEqual(rel, "covers/my-book.jpg")
            self.assertTrue(os.path.isfile(os.path.join(tmp, "covers", "my-book.jpg")))

    @patch("scripts.add_book.cache_cover_image", side_effect=lambda url, bid, dp: f"covers/{bid}.jpg" if url else None)
    @patch("scripts.add_book.fetch_open_library_metadata")
    def test_round_trip_persistence_and_rereads(self, mock_fetch, _mock_cache):
        """Verify add_or_update_book output loads cleanly via load_books() and preserves re-reads."""
        mock_fetch.return_value = {
            "title": "Dune",
            "author": "Frank Herbert",
            "pages": 688,
            "cover_url": "https://example.com/dune.jpg",
            "genres": ["Sci-Fi"],
        }

        with tempfile.TemporaryDirectory() as tmp:
            books_path = os.path.join(tmp, "books.json")

            first = add_or_update_book(
                title="Dune",
                isbn="978-0-441-17271-9",
                words=188000,
                start_date="2024-03-01",
                end_date="2024-03-28",
                data_path=books_path,
            )
            self.assertEqual(first.id, "dune")
            self.assertEqual(first.cover_url, "covers/dune.jpg")

            # Second read on different dates auto-assigns dune-2
            second = add_or_update_book(
                title="Dune",
                start_date="2026-01-10",
                end_date="2026-02-05",
                data_path=books_path,
            )
            self.assertEqual(second.id, "dune-2")

            # Critical round-trip check through strict schema loader
            loaded = load_books(books_path)
            self.assertEqual([b.id for b in loaded], ["dune", "dune-2"])
            self.assertEqual(loaded[0].pages, 688)
            self.assertEqual(loaded[0].word_count, 188000)


if __name__ == "__main__":
    unittest.main()
