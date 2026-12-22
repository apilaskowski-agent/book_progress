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
    extract_photo_exif_date,
    fetch_open_library_metadata,
    main as add_book_main,
    parse_audio_duration,
    parse_crop_box,
    process_local_photo_cover,
    slugify,
)
from src.models import Book, load_books, save_books


class TestAddBook(unittest.TestCase):
    def test_slugify_unicode_and_polish_diacritics(self):
        self.assertEqual(slugify("Dzieci ruiny"), "dzieci-ruiny")
        self.assertEqual(slugify("Łódź & Żółć: Część 2!"), "lodz-zolc-czesc-2")
        self.assertEqual(slugify("  Spaces   And -- Dashes  "), "spaces-and-dashes")
        self.assertEqual(slugify("snake_case__title"), "snake-case-title")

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
    def test_cache_cover_image_downloads_locally_and_rejects_html(self, mock_urlopen):
        mock_resp = io.BytesIO(b"\xff\xd8\xff\xe0fake-jpeg-bytes")
        mock_resp.headers = {"Content-Type": "image/jpeg"}
        mock_resp.__enter__ = lambda s: s
        mock_resp.__exit__ = lambda s, *args: None
        mock_urlopen.return_value = mock_resp

        with tempfile.TemporaryDirectory() as tmp:
            books_path = os.path.join(tmp, "books.json")
            rel = cache_cover_image("https://example.com/test.jpg", "my-book", books_path)
            self.assertEqual(rel, "covers/my-book.jpg")
            self.assertTrue(os.path.isfile(os.path.join(tmp, "covers", "my-book.jpg")))

            # Soft-404 HTML response must be rejected without writing a corrupt .jpg
            html_resp = io.BytesIO(b"<html><body>404 Not Found</body></html>")
            html_resp.headers = {"Content-Type": "text/html; charset=utf-8"}
            html_resp.__enter__ = lambda s: s
            html_resp.__exit__ = lambda s, *args: None
            mock_urlopen.return_value = html_resp

            bad = cache_cover_image("https://example.com/missing.jpg", "bad-book", books_path)
            self.assertIsNone(bad)
            self.assertFalse(os.path.exists(os.path.join(tmp, "covers", "bad-book.jpg")))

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

    @patch("scripts.add_book.cache_cover_image", side_effect=lambda url, bid, dp: f"covers/{bid}.jpg" if url else None)
    @patch("scripts.add_book.fetch_open_library_metadata")
    def test_reread_id_avoids_prefix_collision_and_gap_overwrite(self, mock_fetch, mock_cache):
        mock_fetch.return_value = {
            "title": "Dune",
            "author": "Frank Herbert",
            "pages": 688,
            "cover_url": "https://example.com/dune.jpg",
            "genres": ["Sci-Fi"],
        }
        with tempfile.TemporaryDirectory() as tmp:
            books_path = os.path.join(tmp, "books.json")
            seed = [
                Book(id="dune", title="Dune", author="Frank Herbert", format="book",
                     start_date="2023-01-01", end_date="2023-01-20", pages=688),
                Book(id="dune-messiah", title="Dune Messiah", author="Frank Herbert", format="book",
                     start_date="2023-02-01", end_date="2023-02-10", pages=336),
                Book(id="dune-3", title="Dune", author="Frank Herbert", format="book",
                     start_date="2025-01-01", end_date="2025-01-20", pages=688),
            ]
            save_books(seed, books_path)

            # Should ignore dune-messiah and skip past dune-3 to dune-4 without overwriting dune-3
            added = add_or_update_book(
                title="Dune",
                reread=True,
                start_date="2026-03-01",
                end_date="2026-03-25",
                data_path=books_path,
            )
            self.assertEqual(added.id, "dune-4")
            loaded_ids = [b.id for b in load_books(books_path)]
            self.assertEqual(loaded_ids, ["dune", "dune-messiah", "dune-3", "dune-4"])

    @patch("scripts.add_book.cache_cover_image")
    @patch("scripts.add_book.fetch_open_library_metadata")
    def test_validation_runs_before_cover_download(self, mock_fetch, mock_cache):
        mock_fetch.return_value = {
            "title": "Invalid Dates Book",
            "author": "Author",
            "pages": 300,
            "cover_url": "https://example.com/cover.jpg",
            "genres": ["Sci-Fi"],
        }
        with tempfile.TemporaryDirectory() as tmp:
            books_path = os.path.join(tmp, "books.json")
            with self.assertRaises(ValueError):
                add_or_update_book(
                    title="Invalid Dates Book",
                    start_date="2026-05-20",
                    end_date="2026-05-01",
                    data_path=books_path,
                )
            mock_cache.assert_not_called()

    def test_cli_rejects_unparseable_audio_flag(self):
        with patch("sys.argv", ["add_book.py", "Sample Audio", "-f", "audiobook", "--audio", "four hours"]):
            with self.assertRaises(SystemExit):
                add_book_main()

    def test_extract_photo_exif_date_and_crop_box(self):
        self.assertEqual(parse_crop_box("0.1, 0.2, 0.8, 0.9"), (0.1, 0.2, 0.8, 0.9))
        self.assertIsNone(parse_crop_box("0.8,0.2,0.1,0.9"))
        self.assertIsNone(parse_crop_box("0.1,0.2,1.2,0.9"))
        self.assertIsNone(parse_crop_box("bad"))

        with tempfile.TemporaryDirectory() as tmp:
            heic_stub = os.path.join(tmp, "IMG_1540.HEIC")
            with open(heic_stub, "wb") as f:
                f.write(b"\x00\x00\x00\x18ftypheicExif\x00\x00MM\x00*2025:02:07 02:10:35\x00")
            self.assertEqual(extract_photo_exif_date(heic_stub), "2025:02:07".replace(":", "-"))

            no_exif = os.path.join(tmp, "plain.jpg")
            with open(no_exif, "wb") as f:
                f.write(b"\xff\xd8\xff\xe0no-date-here")
            self.assertIsNone(extract_photo_exif_date(no_exif))

    @patch("scripts.add_book.process_local_photo_cover", side_effect=lambda p, bid, dp, crop_box=None: f"covers/{bid}.jpg")
    def test_photo_workflow_exif_end_date_and_chained_start(self, mock_proc):
        with tempfile.TemporaryDirectory() as tmp:
            books_path = os.path.join(tmp, "books.json")
            save_books(
                [
                    Book(
                        id="rozdroze-krukow",
                        title="Rozdroże kruków",
                        author="Andrzej Sapkowski",
                        format="book",
                        start_date="2025-01-27",
                        end_date="2025-02-01",
                        pages=292,
                        language="Polish",
                    )
                ],
                books_path,
            )
            photo_file = os.path.join(tmp, "IMG_1540.HEIC")
            with open(photo_file, "wb") as f:
                f.write(b"headerExif\x00\x00MM\x00*2025:02:07 02:10:35\x00")

            added = add_or_update_book(
                title="What if? 2. A co, gdyby?",
                author="Randall Munroe",
                isbn="978-83-8015-990-7",
                pages=360,
                words=65000,
                language="Polish",
                genres=["Popular Science"],
                photo_path=photo_file,
                crop_box=(0.14, 0.10, 0.92, 0.87),
                chain_start=True,
                data_path=books_path,
            )
            self.assertEqual(added.start_date, "2025-02-02")
            self.assertEqual(added.end_date, "2025-02-07")
            self.assertEqual(added.cover_url, "covers/what-if-2-a-co-gdyby.jpg")
            mock_proc.assert_called_once()

            # Same-day completion should clamp start_date to end_date rather than exceeding it
            same_day_photo = os.path.join(tmp, "same_day.heic")
            with open(same_day_photo, "wb") as f:
                f.write(b"headerExif\x00\x00MM\x00*2025:02:07 23:00:00\x00")
            same = add_or_update_book(
                title="Short Story",
                author="Author",
                pages=24,
                genres=["Classics"],
                photo_path=same_day_photo,
                chain_start=True,
                data_path=books_path,
            )
            self.assertEqual(same.start_date, "2025-02-07")
            self.assertEqual(same.end_date, "2025-02-07")

    @patch("scripts.add_book.cache_cover_image", side_effect=lambda url, bid, dp: f"covers/{bid}.jpg" if url else None)
    @patch("scripts.add_book.process_local_photo_cover", side_effect=lambda p, bid, dp, crop_box=None: f"covers/{bid}.jpg")
    def test_symmetric_cover_collision_protection_across_updates_and_remote_covers(self, mock_proc, mock_cache):
        with tempfile.TemporaryDirectory() as tmp:
            covers_dir = os.path.join(tmp, "covers")
            os.makedirs(covers_dir, exist_ok=True)
            primary_cover = os.path.join(covers_dir, "diuna.jpg")
            with open(primary_cover, "wb") as cf:
                cf.write(b"\xff\xd8\xff\xe0primary-cover")

            kasia_path = os.path.join(tmp, "books-kasia.json")
            photo_file = os.path.join(tmp, "IMG_2000.JPG")
            with open(photo_file, "wb") as pf:
                pf.write(b"headerExif\x00\x00MM\x00*2026:12:02 19:00:00\x00")

            # 1) Secondary reader adding photo when covers/diuna.jpg exists namespaces to kasia-diuna
            added = add_or_update_book(
                title="Diuna",
                author="Frank Herbert",
                pages=688,
                language="Polish",
                genres=["Sci-Fi"],
                photo_path=photo_file,
                data_path=kasia_path,
            )
            self.assertEqual(added.id, "diuna")
            self.assertEqual(added.cover_url, "covers/kasia-diuna.jpg")
            mock_proc.assert_called_once_with(photo_file, "kasia-diuna", kasia_path, crop_box=None)

            # 2) Updating that collided record (e.g. refining --crop) preserves covers/kasia-diuna.jpg
            mock_proc.reset_mock()
            updated = add_or_update_book(
                title="Diuna",
                author="Frank Herbert",
                pages=688,
                language="Polish",
                genres=["Sci-Fi"],
                photo_path=photo_file,
                crop_box=(0.1, 0.1, 0.9, 0.9),
                data_path=kasia_path,
            )
            self.assertEqual(updated.cover_url, "covers/kasia-diuna.jpg")
            mock_proc.assert_called_once_with(
                photo_file, "kasia-diuna", kasia_path, crop_box=(0.1, 0.1, 0.9, 0.9)
            )

            # 3) Symmetric direction: secondary reader owns covers/osiedle-marzen.jpg first, then primary adds same book
            secondary_first_cover = os.path.join(covers_dir, "osiedle-marzen.jpg")
            with open(secondary_first_cover, "wb") as cf:
                cf.write(b"\xff\xd8\xff\xe0secondary-cover")
            primary_path = os.path.join(tmp, "books.json")

            primary_added = add_or_update_book(
                title="Osiedle marzeń",
                author="Wojciech Chmielarz",
                pages=384,
                language="Polish",
                genres=["Crime"],
                cover_url="https://example.com/osiedle.jpg",
                data_path=primary_path,
            )
            self.assertEqual(primary_added.id, "osiedle-marzen")
            self.assertEqual(primary_added.cover_url, "covers/artur-osiedle-marzen.jpg")
            mock_cache.assert_called_once_with(
                "https://example.com/osiedle.jpg", "artur-osiedle-marzen", primary_path
            )

    @patch("scripts.add_book.add_or_update_book")
    @patch("scripts.add_book.resolve_books_path", return_value="/tmp/books-kasia.json")
    def test_cli_reader_flag_routes_to_resolved_path(self, mock_resolve, mock_add):
        with patch(
            "sys.argv",
            ["add_book.py", "Osiedle marzeń", "--reader", "kasia", "-a", "Wojciech Chmielarz", "-p", "384"],
        ):
            add_book_main()
        mock_resolve.assert_called_once_with(reader="kasia", data_path=None)
        self.assertEqual(mock_add.call_args.kwargs["data_path"], "/tmp/books-kasia.json")


if __name__ == "__main__":
    unittest.main()
