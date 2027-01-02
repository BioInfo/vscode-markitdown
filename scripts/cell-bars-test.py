"""A cell with a bar stays one cell in every kind of table (MD-28).

Run by scripts/functional-test.mjs with the test environment's Python: cell-bars-test.py <runner.py> <folder>
"""
import html
import io
import os
import sys
import zipfile

import openpyxl
import pptx

from runner_cli import Answer, save

FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "test-files", "fixtures")
ROWS = [["Path", "Next"], ["a|b", "x"], ["c\\|d", "y"], ["plain", "z"]]
# As a reader of Markdown needs them: GitHub shows a|b and c\|d for these (tried 2027-01-01).
RIGHT = ["| Path | Next |", "| a\\|b | x |", "| c\\\\\\|d | y |", "| plain | z |"]
WEB = "<table>" + "".join("<tr>" + "".join(f"<td>{html.escape(c)}</td>" for c in row) + "</tr>" for row in ROWS) + "</table>"


def repacked(fixture, changes):
    out = io.BytesIO()
    with zipfile.ZipFile(os.path.join(FIXTURES, fixture)) as old, zipfile.ZipFile(out, "w") as new:
        for name in old.namelist():
            new.writestr(name, changes.get(name, old.read(name)))
    return out.getvalue()


def word():
    cells = lambda row: "".join(f"<w:tc><w:p><w:r><w:t>{html.escape(c)}</w:t></w:r></w:p></w:tc>" for c in row)
    table = "".join(f"<w:tr>{cells(row)}</w:tr>" for row in ROWS)
    return repacked("plain.docx", {"word/document.xml":
        '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body><w:tbl>{table}</w:tbl></w:body></w:document>"})


def slides():
    deck = pptx.Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[6])
    table = slide.shapes.add_table(len(ROWS), 2, 0, 0, 5000000, 2000000).table
    for r, row in enumerate(ROWS):
        for c, text in enumerate(row):
            table.cell(r, c).text = text
    out = io.BytesIO()
    deck.save(out)
    return out.getvalue()


def workbook():
    book = openpyxl.Workbook()
    for row in ROWS:
        book.active.append(row)
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def packed():
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        archive.writestr("page.html", WEB)
    return out.getvalue()


CASES = {"page.html": WEB.encode(), "text.docx": word(), "deck.pptx": slides(), "page.zip": packed(), "book.xlsx": workbook()}
faults = []
for name, data in CASES.items():
    a = Answer(save(name, data))
    got = [line for line in a.text.splitlines() if line.startswith("|") and set(line) - set("| -")]
    if got != RIGHT:
        faults.append(name)
        print(f"{name}: expected {RIGHT}, got {got or a}", file=sys.stderr)

# Outside a table a bar is an ordinary character.
a = Answer(save("words.html", b"<p>this | that</p>"))
if a.text.strip() != "this | that":
    faults.append("words.html")
    print(f"words.html: {a}", file=sys.stderr)

if faults:
    sys.exit(f"{len(faults)} of {len(CASES) + 1} cases are wrong: {', '.join(faults)}")
print("ok")
