#!/usr/bin/env python3
"""Extract text page by page with pypdf and write UTF-8 JSON."""

import json
import sys
from pathlib import Path

from pypdf import PdfReader


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("Usage: extract_pdf.py <input.pdf> <output.json>")

    source, destination = Path(sys.argv[1]), Path(sys.argv[2])
    reader = PdfReader(str(source))
    metadata_title = (reader.metadata.title or '').strip() if reader.metadata else ''
    pages = []
    for index, page in enumerate(reader.pages, start=1):
        pages.append({"pdf_page": index, "raw_text": page.extract_text() or ""})
        if index % 25 == 0 or index == len(reader.pages):
            print(f"Extracted {index}/{len(reader.pages)} PDF pages", file=sys.stderr)

    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(
        json.dumps({
            "source": str(source.resolve()),
            "document_title": metadata_title or None,
            "pages": pages,
        }, ensure_ascii=False),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
