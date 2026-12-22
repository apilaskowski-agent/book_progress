#!/usr/bin/env python3
"""
scripts/add_book.py

CLI helper to fetch metadata (by ISBN or title/author via Open Library),
cache cover thumbnails locally in docs/covers/, and append/update completed
entries in docs/books.json.
"""

import argparse
from datetime import date, datetime, timedelta
import json
import os
import re
import sys
from typing import Any, Dict, List, Optional, Tuple
import unicodedata
import urllib.parse
import urllib.request

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, REPO_ROOT)

from src.models import (  # noqa: E402
    BOOKS_PATH,
    DEFAULT_READER,
    READER_PATHS,
    Book,
    load_books,
    resolve_books_path,
    save_books,
)

USER_AGENT = "BookProgressApp/2.0"
_POLISH_MAP = str.maketrans({"ł": "l", "Ł": "l"})
_SUMMARY_NOISE = ("summary of", "summary :", "study guide", "analysis of", "workbook", "macat")


def slugify(text: str) -> str:
    """Normalize Unicode/Polish text into a clean ASCII URL/ID slug."""
    normalized = unicodedata.normalize("NFKD", text.translate(_POLISH_MAP))
    ascii_text = normalized.encode("ascii", "ignore").decode("ascii").lower().strip()
    ascii_text = re.sub(r"[^a-z0-9\s_-]", "", ascii_text)
    ascii_text = re.sub(r"[\s_-]+", "-", ascii_text)
    return ascii_text.strip("-")


def parse_audio_duration(val: str) -> Optional[int]:
    """Parse '16h 10m', '970m', '8.5h', or plain integer minutes."""
    if not val:
        return None
    cleaned = val.strip().lower()
    if cleaned.isdigit():
        mins = int(cleaned)
        return mins if mins > 0 else None

    h_match = re.search(r"(\d+(?:\.\d+)?)\s*h", cleaned)
    m_match = re.search(r"(\d+)\s*m", cleaned)
    if not h_match and not m_match:
        return None

    hours = float(h_match.group(1)) if h_match else 0.0
    mins = int(m_match.group(1)) if m_match else 0
    total = int(round(hours * 60)) + mins
    return total if total > 0 else None


def _get_json(url: str, timeout: int = 8) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _clean_subjects(subjects: List[Any]) -> List[str]:
    names = [s["name"] if isinstance(s, dict) else str(s) for s in subjects if s]
    clean = [s.strip() for s in names if 1 < len(s.strip()) < 30 and not s.lower().startswith("nyt:")]
    return list(dict.fromkeys(clean))[:4]


def fetch_open_library_metadata(
    title: Optional[str] = None,
    author: Optional[str] = None,
    isbn: Optional[str] = None,
) -> Dict[str, Any]:
    """Query Open Library by ISBN first (if provided), falling back to title/author search."""
    meta: Dict[str, Any] = {
        "title": title,
        "author": author,
        "pages": None,
        "cover_url": None,
        "genres": [],
    }

    if isbn:
        clean_isbn = re.sub(r"[\s-]+", "", isbn)
        key = f"ISBN:{clean_isbn}"
        isbn_url = f"https://openlibrary.org/api/books?bibkeys={urllib.parse.quote(key)}&format=json&jscmd=data"
        try:
            data = _get_json(isbn_url)
            entry = data.get(key)
            if entry:
                meta["title"] = meta["title"] or entry.get("title")
                authors = entry.get("authors") or []
                if not meta["author"] and authors:
                    meta["author"] = authors[0].get("name")
                pages = entry.get("number_of_pages")
                if isinstance(pages, int) and pages > 0:
                    meta["pages"] = pages
                cover = entry.get("cover") or {}
                meta["cover_url"] = cover.get("medium") or cover.get("large")
                meta["genres"] = _clean_subjects(entry.get("subjects") or [])
                if meta["title"] and meta["author"]:
                    return meta
        except Exception as exc:
            print(f"[WARN] Open Library ISBN lookup error: {exc}")

    query_parts = [p for p in (title, author, isbn if not title else None) if p]
    if not query_parts:
        return meta

    q = urllib.parse.quote(" ".join(query_parts))
    search_url = f"https://openlibrary.org/search.json?q={q}&limit=5"
    try:
        data = _get_json(search_url)
        docs = data.get("docs") or []
        if not docs:
            return meta

        filtered = [d for d in docs if not any(sw in d.get("title", "").lower() for sw in _SUMMARY_NOISE)]
        candidates = filtered or docs

        doc = candidates[0]
        if title:
            for cand in candidates:
                if cand.get("cover_i") and cand.get("title", "").lower().strip() == title.lower().strip():
                    doc = cand
                    break

        meta["title"] = meta["title"] or doc.get("title")
        authors = doc.get("author_name") or []
        if not meta["author"] and authors:
            meta["author"] = authors[0]
        if not meta["cover_url"] and doc.get("cover_i"):
            meta["cover_url"] = f"https://covers.openlibrary.org/b/id/{doc['cover_i']}-M.jpg"
        if not meta["genres"]:
            meta["genres"] = _clean_subjects(doc.get("subject") or [])

        if not meta["pages"]:
            pages = doc.get("number_of_pages_median")
            if isinstance(pages, int) and pages > 0:
                meta["pages"] = pages
    except Exception as exc:
        print(f"[WARN] Open Library search error: {exc}")

    return meta


_EXIF_DT_RE = re.compile(rb"(20\d{2}):([01]\d):([0-3]\d) [0-2]\d:[0-5]\d:[0-5]\d")


def extract_photo_exif_date(photo_path: str) -> Optional[str]:
    """Extract YYYY-MM-DD capture date from JPEG/HEIC EXIF bytes using pure stdlib."""
    with open(photo_path, "rb") as f:
        payload = f.read(512 * 1024)
    idx = payload.find(b"Exif\x00\x00")
    search_buf = payload[idx : idx + 65536] if idx != -1 else payload
    for match in _EXIF_DT_RE.finditer(search_buf):
        iso = f"{match.group(1).decode()}-{match.group(2).decode()}-{match.group(3).decode()}"
        try:
            datetime.strptime(iso, "%Y-%m-%d")
            return iso
        except ValueError:
            continue
    return None


def parse_crop_box(val: str) -> Optional[Tuple[float, float, float, float]]:
    """Parse normalized crop box 'x1,y1,x2,y2' with values in [0.0, 1.0]."""
    parts = [p.strip() for p in val.split(",")]
    if len(parts) != 4:
        return None
    try:
        x1, y1, x2, y2 = (float(p) for p in parts)
    except ValueError:
        return None
    if not (0.0 <= x1 < x2 <= 1.0 and 0.0 <= y1 < y2 <= 1.0):
        return None
    return (x1, y1, x2, y2)


def process_local_photo_cover(
    photo_path: str,
    book_id: str,
    data_path: str,
    crop_box: Optional[Tuple[float, float, float, float]] = None,
    max_height: int = 450,
) -> str:
    """Auto-orient, crop, resize, and strip all EXIF/GPS metadata into docs/covers/<book_id>.jpg."""
    try:
        from PIL import Image, ImageOps
    except ImportError as exc:
        raise RuntimeError("Install Pillow (and pillow-heif for HEIC) to process --photo covers.") from exc

    if photo_path.lower().endswith((".heic", ".heif")):
        try:
            import pillow_heif

            pillow_heif.register_heif_opener()
        except ImportError as exc:
            raise RuntimeError("Install pillow-heif to process HEIC/HEIF cover photos.") from exc

    docs_dir = os.path.dirname(os.path.abspath(data_path))
    covers_dir = os.path.join(docs_dir, "covers")
    os.makedirs(covers_dir, exist_ok=True)
    rel_path = f"covers/{book_id}.jpg"
    dest_path = os.path.join(docs_dir, rel_path)

    with Image.open(photo_path) as raw_im:
        im = ImageOps.exif_transpose(raw_im).convert("RGB")

    if crop_box is not None:
        w, h = im.size
        x1, y1, x2, y2 = crop_box
        im = im.crop((int(w * x1), int(h * y1), int(w * x2), int(h * y2)))

    target_h = min(max_height, im.height) if im.height > 0 else max_height
    target_w = max(1, int(round(im.width * (target_h / im.height))))
    clean = Image.new("RGB", (target_w, target_h))
    clean.paste(im.resize((target_w, target_h), Image.Resampling.LANCZOS))
    clean.save(dest_path, format="JPEG", quality=85, optimize=True)
    return rel_path


def _is_valid_image_bytes(payload: bytes, content_type: Optional[str] = None) -> bool:
    """Verify payload matches common image magic bytes and is not HTML/text error output."""
    if not payload or len(payload) < 12:
        return False
    if content_type and not content_type.lower().strip().startswith(("image/", "application/octet-stream")):
        return False
    return (
        payload.startswith(b"\xff\xd8\xff")  # JPEG
        or payload.startswith(b"\x89PNG\r\n\x1a\n")  # PNG
        or payload.startswith((b"GIF87a", b"GIF89a"))  # GIF
        or (payload[:4] == b"RIFF" and payload[8:12] == b"WEBP")  # WebP
    )


def cache_cover_image(cover_url: Optional[str], book_id: str, data_path: str) -> Optional[str]:
    """Download remote cover thumbnail into <docs_dir>/covers/<book_id>.jpg."""
    if not cover_url:
        return None
    if not cover_url.startswith(("http://", "https://")):
        return cover_url

    docs_dir = os.path.dirname(os.path.abspath(data_path))
    covers_dir = os.path.join(docs_dir, "covers")
    os.makedirs(covers_dir, exist_ok=True)
    rel_path = f"covers/{book_id}.jpg"
    dest_path = os.path.join(docs_dir, rel_path)

    try:
        req = urllib.request.Request(cover_url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            headers = getattr(resp, "headers", None)
            content_type = headers.get("Content-Type") if headers else None
            payload = resp.read()
            if not _is_valid_image_bytes(payload, content_type):
                print(f"[WARN] Rejected non-image response from {cover_url} (Content-Type: {content_type})")
                return None
            with open(dest_path, "wb") as f:
                f.write(payload)
            return rel_path
    except Exception as exc:
        print(f"[WARN] Could not cache cover from {cover_url}: {exc}")

    return cover_url


def _allocate_next_reread_id(base_id: str, existing_books: List[Book]) -> str:
    """Allocate next numeric re-read ID (<base_id>-N) without prefix collisions or gap overwrites."""
    suffix_re = re.compile(rf"^{re.escape(base_id)}-(\d+)$")
    suffixes = []
    for b in existing_books:
        if b.id == base_id:
            suffixes.append(1)
        else:
            m = suffix_re.fullmatch(b.id)
            if m:
                suffixes.append(int(m.group(1)))
    if not suffixes:
        return base_id
    return f"{base_id}-{max(suffixes) + 1}"


_LOCAL_COVER_RE = re.compile(r"^covers/([a-z0-9_-]+)\.jpg$")


def _resolve_cover_slug(target_id: str, existing_books: List[Book], data_path: str) -> str:
    """Reuse a record's existing local cover slug on updates, or namespace symmetrically on cross-reader collision."""
    existing_entry = next((b for b in existing_books if b.id == target_id), None)
    if existing_entry and existing_entry.cover_url:
        match = _LOCAL_COVER_RE.fullmatch(existing_entry.cover_url.strip())
        if match:
            return match.group(1)

    docs_dir = os.path.dirname(os.path.abspath(data_path))
    default_cover = os.path.join(docs_dir, "covers", f"{target_id}.jpg")
    if not os.path.exists(default_cover):
        return target_id

    stem = os.path.splitext(os.path.basename(data_path))[0]
    raw_prefix = DEFAULT_READER if stem == "books" else (stem.removeprefix("books-") or "alt")
    prefix = slugify(raw_prefix) or DEFAULT_READER
    return f"{prefix}-{target_id}"


def add_or_update_book(
    title: Optional[str] = None,
    author: Optional[str] = None,
    isbn: Optional[str] = None,
    format_type: str = "book",
    pages: Optional[int] = None,
    words: Optional[int] = None,
    audio_mins: Optional[int] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    language: str = "English",
    rating: Optional[float] = None,
    genres: Optional[List[str]] = None,
    cover_url: Optional[str] = None,
    photo_path: Optional[str] = None,
    crop_box: Optional[Tuple[float, float, float, float]] = None,
    chain_start: bool = False,
    download_cover: bool = True,
    notes: Optional[str] = None,
    reread: bool = False,
    book_id: Optional[str] = None,
    dry_run: bool = False,
    data_path: str = BOOKS_PATH,
) -> Book:
    """Resolve metadata, validate record, and persist to docs/books.json."""
    if photo_path and not os.path.isfile(photo_path):
        raise ValueError(f"Photo file not found: {photo_path}")

    has_local_photo = bool(photo_path)
    need_lookup = not (
        title and author and (cover_url is not None or has_local_photo) and genres and (pages or audio_mins or words)
    )
    online = (
        fetch_open_library_metadata(title=title, author=author, isbn=isbn)
        if need_lookup
        else {"title": title, "author": author, "pages": None, "cover_url": None, "genres": []}
    )

    final_title = title or online.get("title")
    if not final_title:
        raise ValueError("Book title is required when ISBN lookup does not resolve a title.")
    final_author = author or online.get("author") or "Unknown"
    final_pages = (pages if pages is not None else online.get("pages")) if format_type == "book" else None
    final_genres = genres if genres is not None else (online.get("genres") or [])

    existing_books = load_books(data_path) if os.path.exists(data_path) else []

    photo_exif_date = extract_photo_exif_date(photo_path) if photo_path and not end_date else None
    final_end = end_date or photo_exif_date or date.today().isoformat()

    if start_date:
        final_start = start_date
    elif chain_start and existing_books:
        latest_prev = max(b.end_date for b in existing_books if b.end_date <= final_end) if any(
            b.end_date <= final_end for b in existing_books
        ) else None
        if latest_prev:
            next_day = (datetime.strptime(latest_prev, "%Y-%m-%d").date() + timedelta(days=1)).isoformat()
            final_start = min(final_end, next_day)
        else:
            final_start = final_end
    else:
        final_start = final_end

    base_id = book_id or slugify(final_title)
    target_id = base_id

    if reread and not book_id:
        target_id = _allocate_next_reread_id(base_id, existing_books)
    elif not book_id:
        exact = next((b for b in existing_books if b.id == base_id), None)
        if exact and exact.start_date != final_start:
            target_id = _allocate_next_reread_id(base_id, existing_books)

    cover_slug = _resolve_cover_slug(target_id, existing_books, data_path)
    raw_cover = (
        f"covers/{cover_slug}.jpg"
        if photo_path
        else (cover_url if cover_url is not None else online.get("cover_url"))
    )

    book = Book(
        id=target_id,
        title=final_title,
        author=final_author,
        format=format_type,  # type: ignore[arg-type]
        isbn=isbn,
        start_date=final_start,
        end_date=final_end,
        pages=final_pages,
        word_count=words,
        audio_length_minutes=audio_mins if format_type == "audiobook" else None,
        language=language or "English",
        rating=rating,
        genres=final_genres,
        cover_url=raw_cover,
        notes=notes,
    )
    book.validate()

    if dry_run:
        print(json.dumps(book.to_record(), indent=2, ensure_ascii=False))
        return book

    if photo_path:
        book.cover_url = process_local_photo_cover(photo_path, cover_slug, data_path, crop_box=crop_box)
    elif download_cover and raw_cover:
        book.cover_url = cache_cover_image(raw_cover, cover_slug, data_path)

    replaced = False
    for idx, item in enumerate(existing_books):
        if item.id == book.id:
            existing_books[idx] = book
            replaced = True
            break
    if not replaced:
        existing_books.append(book)

    save_books(existing_books, data_path)
    action = "Updated" if replaced else "Added"
    print(f"[INFO] {action} '{book.id}' in {data_path}")
    return book


def main() -> None:
    parser = argparse.ArgumentParser(description="Add or update a completed book in a reader's docs/*.json file.")
    parser.add_argument("title", nargs="?", help="Book title (optional if --isbn resolves it)")
    parser.add_argument(
        "--reader",
        choices=sorted(READER_PATHS.keys()),
        default=DEFAULT_READER,
        help=f"Target reader profile (default: {DEFAULT_READER})",
    )
    parser.add_argument("--file", dest="data_path", help="Explicit target JSON path (overrides --reader)")
    parser.add_argument("--isbn", help="ISBN-10 or ISBN-13")
    parser.add_argument("--author", "-a", help="Author name")
    parser.add_argument("--format", "-f", choices=["book", "audiobook"], default="book")
    parser.add_argument("--pages", "-p", type=int, help="Page count (for print/ebook)")
    parser.add_argument("--words", "-w", type=int, help="Word count (optional)")
    parser.add_argument("--audio", help="Audio duration, e.g. '8h 44m' or '524m'")
    parser.add_argument("--language", "-l", default="English", help="Language (default: English)")
    parser.add_argument("--start", required=False, help="Start date YYYY-MM-DD (defaults to --end)")
    parser.add_argument("--end", required=False, help="Completion date YYYY-MM-DD (defaults to today)")
    parser.add_argument("--rating", "-r", type=float, help="Rating (0.5 to 5.0)")
    parser.add_argument("--genres", "-g", help="Comma-separated genres")
    parser.add_argument("--cover", help="Explicit cover image URL or relative path")
    parser.add_argument("--photo", help="Local book photo (.heic/.jpg/.png): extracts EXIF end date & strips GPS into docs/covers/")
    parser.add_argument("--crop", help="Normalized crop box 'x1,y1,x2,y2' in [0..1] for --photo")
    parser.add_argument("--chain-start", action="store_true", help="Default --start to day after latest preceding book's end_date")
    parser.add_argument("--no-download-cover", action="store_true", help="Keep remote cover URL instead of caching")
    parser.add_argument("--notes", "-n", help="Edition or review note")
    parser.add_argument("--reread", action="store_true", help="Force a new re-read entry with incremented ID")
    parser.add_argument("--id", help="Explicit unique slug ID")
    parser.add_argument("--dry-run", action="store_true", help="Preview JSON record without writing files")

    args = parser.parse_args()
    if not args.title and not args.isbn:
        parser.error("Provide either a title or --isbn.")

    audio_mins = None
    if args.audio is not None:
        audio_mins = parse_audio_duration(args.audio)
        if audio_mins is None:
            parser.error(f"Invalid --audio duration '{args.audio}'. Expected e.g. '8h 44m', '8.5h', or '524m'.")
    crop_box = None
    if args.crop is not None:
        crop_box = parse_crop_box(args.crop)
        if crop_box is None:
            parser.error(f"Invalid --crop '{args.crop}'. Expected 'x1,y1,x2,y2' floats in [0.0, 1.0].")
    genres_list = [g.strip() for g in args.genres.split(",") if g.strip()] if args.genres else None

    add_or_update_book(
        title=args.title,
        author=args.author,
        isbn=args.isbn,
        format_type=args.format,
        pages=args.pages,
        words=args.words,
        audio_mins=audio_mins,
        start_date=args.start,
        end_date=args.end,
        language=args.language,
        rating=args.rating,
        genres=genres_list,
        cover_url=args.cover,
        photo_path=args.photo,
        crop_box=crop_box,
        chain_start=args.chain_start,
        download_cover=not args.no_download_cover,
        notes=args.notes,
        reread=args.reread,
        book_id=args.id,
        dry_run=args.dry_run,
        data_path=resolve_books_path(reader=args.reader, data_path=args.data_path),
    )


if __name__ == "__main__":
    main()
