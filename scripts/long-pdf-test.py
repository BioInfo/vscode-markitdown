"""A long PDF converts to its last page, and a page that is missing is never missing without a word.

Run by scripts/functional-test.mjs with the test environment's Python: long-pdf-test.py <runner.py> <folder>
"""
import io
import re
import time
import zipfile

from runner_cli import Answer, pdf, save


def numbers(text):
    return [int(n) for n in re.findall(r"This is leaf (\d+)\.", text)]


def book(count, empty=()):
    return pdf(["" if n in empty else f"This is leaf {n}." for n in range(1, count + 1)])


# Every page once and in order, around each place where the reading is divided.
for count in (1, 999, 1000, 1001, 1500, 1501, 2345):
    a = Answer(save(f"book{count}.pdf", book(count)))
    assert a.ok and "read by LiteParse" in a.log, a
    assert numbers(a.text) == list(range(1, count + 1)), f"{count} pages: {len(numbers(a.text))} came out, last {numbers(a.text)[-1:]}"
    assert not a.warnings, a.said

# The same without headers and footers, which reads a part a second time when a page is left empty by that.
a = Answer(save("book1500.pdf", book(1500)), args=["--pdf-drop-headers"])
assert a.ok and numbers(a.text) == list(range(1, 1501)), f"{len(numbers(a.text))} came out"

# An empty page is no missing page.
empty = {7, 1000, 1001, 1100, 1199, 1200}
a = Answer(save("empty.pdf", book(1200, empty)))
assert a.ok and numbers(a.text) == [n for n in range(1, 1201) if n not in empty] and not a.warnings, a.said

# In a ZIP file too.
packed = io.BytesIO()
with zipfile.ZipFile(packed, "w") as archive:
    archive.writestr("book.pdf", book(1234))
a = Answer(save("book.zip", packed.getvalue()))
assert a.ok and numbers(a.text) == list(range(1, 1235)), f"ZIP: {len(numbers(a.text))} came out"

# Warnings name the pages by their number in the PDF, and count all of them.
scans = pdf([None if n in (3, 1003, 1100) else f"This is leaf {n}." for n in range(1, 1201)])
a = Answer(save("scans.pdf", scans))
assert a.ok and "3 of 1200 pages are scans and have no text (pages 3, 1003 and 1100)." in a.warnings, a.said

# A PDF that says it has more pages than there are.
a = Answer(save("claims.pdf", book(1100).replace(b"/Count 1100", b"/Count 2300")))
assert a.ok and numbers(a.text) == list(range(1, 1101)), a
assert "1200 of 2300 pages could not be read (pages 1101 to 2300)." in a.warnings, a.said

started = time.monotonic()
a = Answer(save("claims-more.pdf", book(12).replace(b"/Count 12", b"/Count 999999")))
assert a.ok and numbers(a.text) == list(range(1, 13)), a
assert "999987 of 999999 pages could not be read (pages 13 to 999999)." in a.warnings, a.said
assert time.monotonic() - started < 10, "it looked for every page that is not there"

# Whatever makes LiteParse leave out pages: the person is told.
lazy = """
import os
sys.path.insert(0, os.path.dirname(sys.argv[1]))
import pdf_engine
real = pdf_engine.load
def load():
    LiteParse = real()
    class Lazy:
        def __init__(self, **options): self.reader = LiteParse(**options)
        def parse(self, path):
            result = self.reader.parse(path)
            result.pages = [p for p in result.pages if p.page_num not in LOST]
            return result
    return Lazy
pdf_engine.load = load
LOST = """
a = Answer(save("lazy.pdf", book(1050)), code=lazy + "(5, 6, 1040)")
assert a.ok and "3 of 1050 pages could not be read (pages 5, 6 and 1040)." in a.warnings, a.said

# One bad stretch in the middle does not end the book.
a = Answer(save("hole.pdf", book(2100)), code=lazy + "range(501, 1001)")
assert a.ok and numbers(a.text) == [*range(1, 501), *range(1001, 2101)], f"{len(numbers(a.text))} came out"
assert "500 of 2100 pages could not be read (pages 501 to 1000)." in a.warnings, a.said

# Memory stays flat: 3,000 full pages took more than the 2 GB the runner allows when all were kept.
line = ("The quick brown fox jumps over the lazy dog and runs along the river bank until night comes down " * 2)[:100]
full = pdf(["\n".join([f"This is leaf {n}."] + [line] * 55) for n in range(1, 3001)])
a = Answer(save("full.pdf", full))
assert a.ok and numbers(a.text) == list(range(1, 3001)), a.error or f"{len(numbers(a.text))} came out"
assert a.text.count("quick brown fox") >= 3000 * 55, a.text.count("quick brown fox")
print("ok")
