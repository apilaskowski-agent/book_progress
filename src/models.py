"""
Data model, schema validation, and JSON persistence for book_progress.
All entries represent completed reads or audiobooks stored in reader JSON files under docs/.
"""

from dataclasses import dataclass, field
from datetime import datetime, date
import json
import os
import re
from typing import Any, Dict, List, Literal, Optional

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DOCS_DIR = os.path.join(REPO_ROOT, "docs")
BOOKS_PATH = os.path.join(DOCS_DIR, "books.json")
KASIA_BOOKS_PATH = os.path.join(DOCS_DIR, "books-kasia.json")
DEFAULT_READER = "artur"
READER_PATHS: Dict[str, str] = {
    "artur": BOOKS_PATH,
    "kasia": KASIA_BOOKS_PATH,
}


def resolve_books_path(reader: str = DEFAULT_READER, data_path: Optional[str] = None) -> str:
    """Return explicit data_path if provided, otherwise resolve reader key to its JSON path."""
    if data_path:
        return data_path
    key = (reader or "").strip().lower()
    if key not in READER_PATHS:
        valid = ", ".join(sorted(READER_PATHS))
        raise ValueError(f"Unknown reader '{reader}'. Expected one of: {valid}")
    return READER_PATHS[key]

BookFormat = Literal["book", "audiobook"]

_ISBN_CLEAN_RE = re.compile(r"[\s-]+")
_ISBN10_RE = re.compile(r"^\d{9}[\dXx]$")
_ISBN13_RE = re.compile(r"^\d{13}$")
_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def format_duration(minutes: Optional[int]) -> Optional[str]:
    """Format duration in minutes as 'Xh Ym', 'Xh', or 'Ym'."""
    if minutes is None or minutes <= 0:
        return None
    hours, mins = divmod(minutes, 60)
    if hours and mins:
        return f"{hours}h {mins}m"
    if hours:
        return f"{hours}h"
    return f"{mins}m"


def is_valid_isbn(isbn: str) -> bool:
    """Return True if isbn is a structurally valid ISBN-10 or ISBN-13 string."""
    cleaned = _ISBN_CLEAN_RE.sub("", isbn)
    return bool(_ISBN10_RE.match(cleaned) or _ISBN13_RE.match(cleaned))


def _parse_iso_date(value: Optional[str], field_name: str, book_id: str) -> date:
    if not value or not isinstance(value, str) or not _ISO_DATE_RE.fullmatch(value):
        raise ValueError(f"Book '{book_id}' invalid '{field_name}'={value!r}: expected zero-padded YYYY-MM-DD")
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError as exc:
        raise ValueError(f"Book '{book_id}' invalid calendar date '{field_name}'='{value}'") from exc


@dataclass
class Book:
    id: str
    title: str
    author: str
    format: BookFormat
    start_date: str
    end_date: str
    isbn: Optional[str] = None
    pages: Optional[int] = None
    word_count: Optional[int] = None
    audio_length_minutes: Optional[int] = None
    language: str = "English"
    rating: Optional[float] = None
    genres: List[str] = field(default_factory=list)
    cover_url: Optional[str] = None
    notes: Optional[str] = None

    def __post_init__(self) -> None:
        if not self.language:
            self.language = "English"
        if self.genres is None:
            self.genres = []

    def validate(self) -> None:
        """Validate book record integrity."""
        for attr in ("id", "title", "author", "language"):
            val = getattr(self, attr)
            if not val or not isinstance(val, str) or not val.strip():
                raise ValueError(f"Book missing valid non-empty '{attr}': {self}")

        if self.format not in ("book", "audiobook"):
            raise ValueError(f"Book '{self.id}' format must be 'book' or 'audiobook', got '{self.format}'")

        start_d = _parse_iso_date(self.start_date, "start_date", self.id)
        end_d = _parse_iso_date(self.end_date, "end_date", self.id)
        if end_d < start_d:
            raise ValueError(f"Book '{self.id}' end_date ({self.end_date}) precedes start_date ({self.start_date})")

        if self.isbn is not None:
            if not isinstance(self.isbn, str) or not is_valid_isbn(self.isbn):
                raise ValueError(f"Book '{self.id}' has invalid ISBN '{self.isbn}'")

        if self.pages is not None and (not isinstance(self.pages, int) or isinstance(self.pages, bool) or self.pages <= 0):
            raise ValueError(f"Book '{self.id}' pages must be a positive integer, got {self.pages!r}")
        if self.word_count is not None and (
            not isinstance(self.word_count, int) or isinstance(self.word_count, bool) or self.word_count <= 0
        ):
            raise ValueError(f"Book '{self.id}' word_count must be a positive integer, got {self.word_count!r}")
        if self.audio_length_minutes is not None and (
            not isinstance(self.audio_length_minutes, int)
            or isinstance(self.audio_length_minutes, bool)
            or self.audio_length_minutes <= 0
        ):
            raise ValueError(
                f"Book '{self.id}' audio_length_minutes must be a positive integer, got {self.audio_length_minutes!r}"
            )

        if self.format == "book":
            if self.pages is None and self.word_count is None:
                raise ValueError(f"Print/ebook '{self.id}' must have positive 'pages' or 'word_count'")
            if self.audio_length_minutes is not None:
                raise ValueError(f"Print/ebook '{self.id}' must not set 'audio_length_minutes'")
        else:
            if self.audio_length_minutes is None:
                raise ValueError(f"Audiobook '{self.id}' must have positive 'audio_length_minutes'")
            if self.pages is not None:
                raise ValueError(f"Audiobook '{self.id}' must not set 'pages'")

        if self.rating is not None and not (0.5 <= float(self.rating) <= 5.0):
            raise ValueError(f"Book '{self.id}' rating must be between 0.5 and 5.0, got {self.rating}")

        if not isinstance(self.genres, list) or any(not isinstance(g, str) or not g.strip() for g in self.genres):
            raise ValueError(f"Book '{self.id}' genres must be a list of non-empty strings")

    @property
    def duration_days(self) -> int:
        """Inclusive reading/listening duration in days."""
        s = _parse_iso_date(self.start_date, "start_date", self.id)
        e = _parse_iso_date(self.end_date, "end_date", self.id)
        return (e - s).days + 1

    @property
    def audio_duration_formatted(self) -> Optional[str]:
        return format_duration(self.audio_length_minutes)

    def to_record(self) -> Dict[str, Any]:
        """Return strictly the persisted schema fields for docs/books.json."""
        return {
            "id": self.id,
            "title": self.title,
            "author": self.author,
            "format": self.format,
            "isbn": self.isbn,
            "start_date": self.start_date,
            "end_date": self.end_date,
            "pages": self.pages,
            "word_count": self.word_count,
            "audio_length_minutes": self.audio_length_minutes,
            "language": self.language,
            "rating": self.rating,
            "genres": list(self.genres),
            "cover_url": self.cover_url,
            "notes": self.notes,
        }


def load_books(json_path: str = BOOKS_PATH) -> List[Book]:
    """Load and validate all books from docs/books.json."""
    with open(json_path, "r", encoding="utf-8") as f:
        raw = json.load(f)

    if not isinstance(raw, list):
        raise ValueError(f"Expected JSON array in {json_path}")

    books: List[Book] = []
    seen_ids = set()
    for idx, item in enumerate(raw):
        if not isinstance(item, dict):
            raise ValueError(f"Entry #{idx} in {json_path} must be an object")
        try:
            book = Book(**item)
        except TypeError as exc:
            raise ValueError(f"Invalid fields in entry #{idx} ({item.get('id', 'unknown')}): {exc}") from exc
        book.validate()
        if book.id in seen_ids:
            raise ValueError(f"Duplicate book id '{book.id}' in {json_path}")
        seen_ids.add(book.id)
        books.append(book)
    return books


def save_books(books: List[Book], json_path: str = BOOKS_PATH) -> None:
    """Validate and persist books to docs/books.json."""
    seen_ids = set()
    records = []
    for book in books:
        book.validate()
        if book.id in seen_ids:
            raise ValueError(f"Duplicate book id '{book.id}'")
        seen_ids.add(book.id)
        records.append(book.to_record())

    os.makedirs(os.path.dirname(os.path.abspath(json_path)), exist_ok=True)
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(records, f, indent=2, ensure_ascii=False)
        f.write("\n")
