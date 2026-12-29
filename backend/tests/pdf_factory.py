"""Builds small, valid text PDFs for tests without any PDF library.

"{^2}" in a line is drawn as a small, raised 2.
"""

import re


def make_pdf(pages: list[list[str]], title: str | None = None) -> bytes:
    objects: list[bytes] = []
    page_ids: list[int] = []
    font_id = 3
    next_id = 4
    page_objects: list[tuple[int, bytes]] = []
    for lines in pages:
        stream_lines = ["BT", "/F1 11 Tf", "14 TL", "72 720 Td"]
        for line in lines:
            escaped = line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
            drawn = re.sub(r"\{\^(.+?)\}", r") Tj /F1 7 Tf 4 Ts (\1) Tj 0 Ts /F1 11 Tf (", escaped)
            stream_lines.append(f"({drawn}) Tj T*")
        stream_lines.append("ET")
        stream = "\n".join(stream_lines).encode("latin-1")
        content_id, page_id = next_id, next_id + 1
        next_id += 2
        page_objects.append(
            (content_id, b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
        )
        page_objects.append(
            (
                page_id,
                (
                    f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
                    f"/Contents {content_id} 0 R /Resources << /Font << /F1 {font_id} 0 R >> >> >>"
                ).encode(),
            )
        )
        page_ids.append(page_id)
    info_id = next_id
    kids = " ".join(f"{pid} 0 R" for pid in page_ids)
    objects_by_id: dict[int, bytes] = {
        1: b"<< /Type /Catalog /Pages 2 0 R >>",
        2: f"<< /Type /Pages /Kids [{kids}] /Count {len(page_ids)} >>".encode(),
        font_id: b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        **dict(page_objects),
    }
    if title:
        objects_by_id[info_id] = f"<< /Title ({title}) >>".encode("latin-1")
    out = bytearray(b"%PDF-1.4\n")
    offsets: dict[int, int] = {}
    for object_id in sorted(objects_by_id):
        offsets[object_id] = len(out)
        out += f"{object_id} 0 obj\n".encode() + objects_by_id[object_id] + b"\nendobj\n"
    size = max(objects_by_id) + 1
    xref = len(out)
    out += f"xref\n0 {size}\n0000000000 65535 f \n".encode()
    for object_id in range(1, size):
        out += f"{offsets.get(object_id, 0):010d} 00000 n \n".encode()
    trailer = f"trailer\n<< /Size {size} /Root 1 0 R"
    if title:
        trailer += f" /Info {info_id} 0 R"
    out += f"{trailer} >>\nstartxref\n{xref}\n%%EOF\n".encode()
    del objects
    return bytes(out)
