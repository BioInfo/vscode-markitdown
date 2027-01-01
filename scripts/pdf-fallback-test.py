"""Which program reads a PDF: LiteParse, and markitdown when it is chosen, or when LiteParse is missing or fails on one file.

Run by scripts/functional-test.mjs with the test environment's Python: pdf-fallback-test.py <runner.py> <folder>
"""
import os
import subprocess
import sys

from runner_cli import Answer, pdf, save

root = os.path.dirname(os.path.dirname(os.path.abspath(sys.argv[1])))
report = os.path.join(root, "test-files", "fixtures", "field-report.pdf")
locked = os.path.join(root, "test-files", "pdf", "locked.pdf")
HEADING = "# Field Report: Winter Bird Count"  # markitdown finds no headings in a PDF
SENTENCE = "Herons were seen at every station"
WORDS = [[f"{a}{b}" for b in ("berry", "cloud", "stone")] for a in ("Red", "Blue", "Green", "White", "Dark", "Pale")]
ENGINE = "engine = runner._sibling('pdf_engine')\n"


def fails(error):
    return ENGINE + f"def convert(path, headers=True): raise {error}\nengine.convert = convert"


a = Answer(report)
assert HEADING in a.text and SENTENCE in a.text, a
assert "field-report.pdf: read by LiteParse 2.26.0" in a.log, a.log

a = Answer(report, args=["--pdf-markitdown"])
assert HEADING not in a.text and SENTENCE in a.text and not a.warnings, a
assert "field-report.pdf: read by markitdown" in a.log, a.log

missing = ENGINE + "def load(): raise engine.EngineUnavailable('LiteParse is not installed.')\nengine.load = load"
stumbles = fails("IndexError('ours')")
for code, why in ((missing, "LiteParse is not installed."), (stumbles, "IndexError: ours")):
    a = Answer(report, code=code)
    assert a.ok and HEADING not in a.text and SENTENCE in a.text, (why, a)
    assert "read by markitdown" in a.log and why in a.log, (why, a.log)

a = Answer(report, code=fails("engine.EngineFailed('It broke.')"))
assert a.ok and SENTENCE in a.text and "LiteParse could not read this PDF, so markitdown did" in a.said, a

# LiteParse is written in Rust, and what goes wrong there arrives as a BaseException called PanicException.
panics = ENGINE + '''
class PanicException(BaseException): pass
class LiteParse:
    def __init__(self, **options): pass
    def parse(self, path): raise PanicException("index out of bounds")
engine.load = lambda: LiteParse'''
a = Answer(report, code=panics)
assert a.ok and SENTENCE in a.text and "LiteParse could not read this PDF, so markitdown did" in a.said, a
a = subprocess.run([sys.executable, "-c", f'''import importlib.util, sys
s = importlib.util.spec_from_file_location("runner", sys.argv[1]); runner = importlib.util.module_from_spec(s); s.loader.exec_module(runner)
{fails("KeyboardInterrupt()")}
runner.main(["convert", sys.argv[2], sys.argv[3]])''', sys.argv[1], report, os.path.join(sys.argv[2], "stopped.md")], capture_output=True, text=True)
assert "KeyboardInterrupt" in a.stderr and "RESULT:" not in a.stdout, "stopping the program is no fault of LiteParse"

# Its own reason, and markitdown is not asked.
a = Answer(report, code=fails("engine.EngineFailed('Far too big.', 'greedy', False)"))
assert not a.ok and a.error == "Far too big." and a.result["error_type"] == "limit" and not a.written, a

# Pages that differ only in a number are no page headers, and a page never comes out empty without a word.
awards = save("awards.pdf", pdf([f"Certificate\nAwarded to person {n}\nfor good work" for n in range(1, 7)]))
for args in ([], ["--pdf-drop-headers"]):
    a = Answer(awards, args=args)
    assert all(f"person {n}" in a.text for n in range(1, 7)) and not a.warnings, (args, a)
book = save("book.pdf", pdf([f"The Long Report\n" + "\n".join(f"{word} stands on page {n} alone." for word in WORDS[n]) for n in range(6)]))
assert Answer(book).text.count("The Long Report") == 6
a = Answer(book, args=["--pdf-drop-headers"])
assert a.text.count("The Long Report") == 0 and all(word in a.text for words in WORDS for word in words), a

# The limit against files that unpack to gigabytes holds whoever reads the PDF.
small = ENGINE + "engine._UNPACKED_BYTES = 1000; engine._UNPACKED_TIMES = 0"
for code, args in ((small, []), (small, ["--pdf-markitdown"]), (small + "\n" + missing.partition("\n")[2], [])):
    a = Answer(report, args=args, code=code)
    assert not a.ok and a.result["error_type"] == "limit", (args, a)

for args in ([], ["--pdf-markitdown"]):
    a = Answer(locked, args=args)
    assert not a.ok and a.result["error_type"] == "password" and "password" in a.error, (args, a)
print("ok")
