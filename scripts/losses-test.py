"""One line says what is missing (MD-05).

Run by scripts/functional-test.mjs with the test environment's Python: losses-test.py <runner.py> <folder>

The limit for glued words, measured 2026-12-31 on real files, share of letters in runs of 18 or more:
glued: two papers 62% and 30%, NIST AI RMF 31%, three pages of an EU regulation in German 14% and in French 11%.
Right: the same German pages read by another program 4%, French 0.3%; NIST SP 800-53, a scanned book and IRS 1040 0 to 0.2%.
"""
import importlib.util
import io
import json
import os
import sys
import time
import zipfile

from runner_cli import Answer, ole, pdf, save

FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "test-files", "fixtures")
PROSE = "This page holds ordinary words that anybody can read without any trouble at all"


def convert(name, data, **options):
    a = Answer(save(name, data), **options)
    assert a.ok, f"{name}: {a}"
    return a


def fixture(name):
    with open(os.path.join(FIXTURES, name), "rb") as fh:
        return fh.read()


def packed(files, base=None):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as new:
        if base:
            with zipfile.ZipFile(io.BytesIO(base)) as old:
                for member in old.namelist():
                    if member not in files:
                        new.writestr(member, old.read(member))
        for name, data in files.items():
            new.writestr(name, data)
    return out.getvalue()


# Pages without text.
a = convert("half.pdf", pdf([PROSE, PROSE, "", None, None, None]))
assert a.warnings == ["3 of 6 pages are scans and have no text (pages 4 to 6)."], a
a = convert("some.pdf", pdf([None, PROSE, None, PROSE, None, None]))
assert a.warnings == ["4 of 6 pages are scans and have no text (pages 1, 3, 5 and 6)."], a
a = convert("scan.pdf", pdf([None, None]))
assert not a.written and a.said.startswith("All 2 pages are scans"), a
a = convert("whole.pdf", pdf([PROSE, "", PROSE]))
assert not a.warnings, a

# Glued words. German compounds and Chinese are words, not glue.
glued = "\n".join([PROSE.replace(" ", "")] * 6)
a = convert("glued.pdf", pdf([glued]))
assert len(a.warnings) == 1 and "without the spaces" in a.said and "100%" in a.said, a
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("left_out", os.path.join(os.path.dirname(sys.argv[1]), "left_out.py"))
left_out = importlib.util.module_from_spec(spec)
spec.loader.exec_module(left_out)
german = ("Das Bundesausbildungsförderungsgesetz regelt, wie der Staat junge Menschen in der Schule und im Studium mit Geld unterstützt. "
          "Wer einen Antrag stellt, muss angeben, was die Eltern verdienen und ob er bei ihnen wohnt. "
          "Das Amt rechnet dann aus, wie viel Geld es im Monat gibt, und schreibt einen Brief mit der Antwort. "
          "Die Hälfte davon ist geschenkt, die andere Hälfte wird nach dem Studium in kleinen Teilen zurückgezahlt. ")
assert not left_out.pdf_text(german), left_out.glued_share(german)
assert not left_out.pdf_text("这是一个没有空格的句子它有很多字但是每个字都在正确的位置上面" * 30)

# Pictures and charts.
a = convert("picture.docx", fixture("with_image.docx"))
assert "1 picture was left out" in a.said, a
a = convert("picture.docx", fixture("with_image.docx"), args=["--keep-data-uris"])
assert "data:image/" in a.text and not a.warnings, a
a = convert("none.docx", fixture("plain.docx"))
assert not a.warnings, a
from openpyxl import Workbook  # noqa: E402
from openpyxl.chart import BarChart, Reference  # noqa: E402
from openpyxl.drawing.image import Image as SheetImage  # noqa: E402
from PIL import Image  # noqa: E402
from pptx import Presentation  # noqa: E402

photo = os.path.join(sys.argv[2], "photo.png")
Image.new("RGB", (40, 30), "teal").save(photo)
book = Workbook()
sheet = book.active
for row in (["a", 1], ["b", 2]):
    sheet.append(row)
chart = BarChart()
chart.add_data(Reference(sheet, min_col=2, min_row=1, max_row=2))
sheet.add_chart(chart, "D2")
sheet.add_image(SheetImage(photo), "D20")
sheet.add_image(SheetImage(photo), "D30")
out = io.BytesIO()
book.save(out)
a = convert("sheet.xlsx", out.getvalue())
assert "2 pictures and 1 chart were left out." in a.said, a
deck = Presentation()
for _ in range(2):
    deck.slides.add_slide(deck.slide_layouts[5]).shapes.add_picture(photo, 0, 0)
out = io.BytesIO()
deck.save(out)
a = convert("deck.pptx", out.getvalue())
assert "2 pictures were left out" in a.said, a
a = convert("inside.html", b'<p>Hi</p><img src="data:image/png;base64,AAAA"><img src="beside.png">')
assert "1 picture was left out" in a.said and "beside.png" in a.text, a
a = convert("book.epub", packed({
    "META-INF/container.xml": '<container><rootfiles><rootfile full-path="b/c.opf"/></rootfiles></container>',
    "b/c.opf": '<package xmlns:dc="x"><metadata><dc:title>Tale</dc:title></metadata><manifest><item id="i" href="p.xhtml"/></manifest><spine><itemref idref="i"/></spine></package>',
    "b/p.xhtml": '<html><body><p>Once upon a time</p><img src="map.png"/></body></html>'}))
assert "Once upon a time" in a.text and "1 picture was left out." in a.said, a

# Notebook and mail.
cell = {"cell_type": "code", "metadata": {}, "execution_count": 1}
results = [
    ("print(2)", [{"output_type": "stream", "name": "stdout", "text": ["10%\r", "99%\r", "done\n", "```\n"]}]),
    ("1 + 1", [{"output_type": "execute_result", "data": {"text/plain": ["2"], "text/html": ["<b>2</b>"]}}]),
    ("1 / 0", [{"output_type": "error", "ename": "ZeroDivisionError", "evalue": "division by zero", "traceback": ["\x1b[31mlong\x1b[0m"]}]),
    ("plot()", [{"output_type": "display_data", "data": {"image/png": "AAAA", "text/plain": ["<Figure size 640x480>"]}},
                {"output_type": "display_data", "data": {"text/html": ["<iframe></iframe>"]}}]),
    ("quiet()", []),
]
book = {"nbformat": 4, "nbformat_minor": 5, "metadata": {}, "cells": [{**cell, "source": [s], "outputs": o} for s, o in results]}
a = convert("book.ipynb", json.dumps(book).encode())
assert "```python\nprint(2)\n```\n\n````\ndone\n```\n````\n\n```python\n1 + 1\n```\n\n```\n2\n```" in a.text, a.text
assert "```\nZeroDivisionError: division by zero\n```" in a.text and a.text.endswith("quiet()\n```"), a.text
assert a.warnings == ["1 picture and 1 web page in the results were left out."], a
mail = {"__properties_version1.0": b"", "__recip_version1.0_#00000000/__properties_version1.0": b"",
        "__substg1.0_0037001F": "Offer".encode("utf-16-le"),
        "__substg1.0_1000001F": "See the attachment.".ljust(3000).encode("utf-16-le"),
        "__attach_version1.0_#00000000/__substg1.0_3707001F": "Angebot März.pdf".encode("utf-16-le"),
        "__attach_version1.0_#00000001/__substg1.0_3704001F": "logo.png".encode("utf-16-le")}
a = convert("mail.msg", ole(mail))
assert "See the attachment." in a.text and a.warnings == ["2 attachments were left out: Angebot März.pdf, logo.png."], a
del mail["__substg1.0_1000001F"]
a = convert("no-text.msg", ole(mail))
assert "stored in a form that is not read" in a.said, a

# A ZIP names what is not in the result, and never pastes a damaged file in as raw text.
half = pdf([PROSE] * 40)
half = half[: len(half) // 2]
word = fixture("plain.docx")
with zipfile.ZipFile(io.BytesIO(word)) as z:
    body = z.read("word/document.xml")
broken = packed({"word/document.xml": body[: len(body) // 2]}, base=word)
inner = packed({"deep.csv": "a;b\n1;2\n"})
archive = packed({"good.docx": word, "half.pdf": half, "broken.docx": broken, "scan.pdf": pdf([PROSE, None]), "program.exe": b"MZ\x90\0\3\0\0\0" * 99,
                  "inner.zip": inner, "__MACOSX/._good.docx": b"\0\5\x16\7", "folder/": b"", "french.csv": "é;è\n".encode("cp1252"),
                  "words.docx": b"these are only words\n" * 9, "../../escape.txt": "plain words"})
a = convert("all.zip", archive)
assert a.text.startswith("Content from the zip file `all.zip`:"), f"the person's folder is in the text: {a.text[:200]}"
assert "## File: good.docx" in a.text and "Plain Doc" in a.text and "| é | è |" in a.text and "| 1 | 2 |" in a.text and "plain words" in a.text, a
assert "%PDF" not in a.text and "half.pdf" not in a.text and "word/document" not in a.text and "<w:" not in a.text and "only words" not in a.text, "a damaged file was pasted in"
assert "4 files were left out." in a.warnings, a
for start in ("half.pdf: ", "broken.docx: ", "words.docx: ", "program.exe: ", "scan.pdf: 1 of 2 pages is a scan and has no text (page 2)", "french.csv: "):
    assert any(w.startswith(start) for w in a.warnings), f"{start}: {a.warnings}"
assert "MACOSX" not in a.said, a
for name, data in (("half.pdf", half), ("broken.docx", broken)):
    a = Answer(save(name, data))
    assert not a.ok and a.result["error_type"] == "corrupt" and "damaged" in a.error and not a.written, a
# Windows does not delete a file that something still holds. That costs neither the member nor the ZIP.
held = '''import os
unlink = os.unlink
def refuse(path, *args, **kwargs):
    if "markitdown-" in str(path): raise PermissionError(13, "in use", path)
    return unlink(path, *args, **kwargs)
os.unlink = refuse'''
a = Answer(save("held.zip", packed({"broken.docx": broken, "half.pdf": half, "a.csv": "x,y\n1,2\n", "b.csv": "x,y\n3,4\n"})), code=held)
assert a.ok and "| 1 | 2 |" in a.text and "| 3 | 4 |" in a.text and "2 files were left out." in a.warnings, a
locked = bytearray(packed({"a.txt": "secret"}))
for sign, place in ((b"PK\3\4", 6), (b"PK\1\2", 8)):
    locked[locked.find(sign) + place] |= 1
a = convert("locked.zip", bytes(locked))
assert not a.written and "a.txt: it is protected with a password." in a.said, a
a = Answer(save("not.zip", b"plain words"))
assert not a.ok and "damaged or not really" in a.error, a

# Passwords, and files with another type's name.
a = Answer(save("locked.xlsx", ole({"EncryptedPackage": b"x", "EncryptionInfo": b"y"})))
assert not a.ok and a.result["error_type"] == "password" and "password" in a.error, a
a = Answer(save("old.docx", ole({"WordDocument": b"x"})))
assert not a.ok and "old Office format" in a.error, a
# One very long line takes no longer than its length: printed JSON, a page or a table made by a program.
long = "abcdefghi " * 100_000
bar = "".join(f"{n}%\r" for n in range(100)) + "done\n"
cell = {"cell_type": "code", "metadata": {}, "source": "run()", "outputs": [{"output_type": "stream", "name": "stdout", "text": bar + long}]}
for name, data in (("long.ipynb", json.dumps({"nbformat": 4, "nbformat_minor": 5, "metadata": {}, "cells": [cell]})), ("long.csv", f"a;b\n{long};{long}\n"),
                   ("long.json", json.dumps([long])), ("long.html", f"<p>{long}</p><img src='data:image/png;base64,{long.replace(' ', 'A')}'>")):
    start = time.monotonic()
    a = convert(name, data.encode())
    assert a.ok and long.strip()[:5000] in a.text and time.monotonic() - start < 20, (name, time.monotonic() - start, a.ok)
    assert name != "long.ipynb" or "done" in a.text and "98%" not in a.text, "a progress bar keeps only its last state"

a = convert("web.xls", "<html><table><tr><th>Nom</th></tr><tr><td>Hélène</td></tr></table></html>".encode("cp1252"))
assert "| Nom |" in a.text and "Hélène" in a.text and "really a web page" in a.said, a
a = convert("tabs.xls", b"a\tb\n1\t2\n")
assert "| 1 | 2 |" in a.text and "really a text table" in a.said, a
a = convert("new.xls", fixture("sheet.xlsx"))
assert "Alice" in a.text, a
a = Answer(save("junk.xls", bytes(range(256)) * 9))
assert not a.ok and a.result["error_type"] == "corrupt", a
print("ok")
