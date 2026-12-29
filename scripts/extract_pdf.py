#!/usr/bin/env python3
"""Extract text page by page and render page images with pypdfium2."""

import json
import sys
from pathlib import Path

import pypdfium2 as pdfium
from pypdf import PdfReader


def main() -> None:
    if len(sys.argv) != 4:
        raise SystemExit("Usage: extract_pdf.py <input.pdf> <output.json> <images-dir>")

    source, destination, images_dir = map(Path, sys.argv[1:])
    images_dir.mkdir(parents=True, exist_ok=True)
    reader = PdfReader(str(source))
    pdf_doc = pdfium.PdfDocument(str(source))
    if len(pdf_doc) != len(reader.pages):
        raise RuntimeError("pypdf and pypdfium2 report different page counts")

    metadata_title = (reader.metadata.title or "").strip() if reader.metadata else ""
    pages = []
    for index, page in enumerate(reader.pages):
        pdf_page = index + 1
        image_name = f"page-{pdf_page:04d}.jpg"
        image_path = images_dir / image_name
        pdfium_page = pdf_doc[index]
        try:
            bitmap = pdfium_page.render(scale=2.5)
            pil_image = bitmap.to_pil().convert("RGB")
            pil_image.save(image_path, "JPEG", quality=90, optimize=True)
            width, height = pil_image.size
        finally:
            pdfium_page.close()

        pages.append({
            "pdf_page": pdf_page,
            "raw_text": page.extract_text() or "",
            "render_path": str(image_path.resolve()),
            "width": width,
            "height": height,
        })
        if pdf_page % 25 == 0 or pdf_page == len(reader.pages):
            print(f"Extracted and rendered {pdf_page}/{len(reader.pages)} PDF pages", file=sys.stderr)

    pdf_doc.close()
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
