"""Long books and big parts convert; a file that takes too much ends with a plain answer (MD-14).

Run by scripts/functional-test.mjs with the test environment's Python: limits-test.py <runner.py> <folder>
"""
import io
import os
import sys
import zipfile
import zlib
from importlib.metadata import version

from runner_cli import Answer, pdf, save

# 350 pages of 3,000 characters, one line of 100 on 30 lines: prose, so markitdown reads and counts it twice.
line = ("The quick brown fox jumps over the lazy dog and runs along the river bank until night comes down " * 2)[:100]
book = save("book.pdf", pdf(["\n".join([line] * 30)], repeat=350))
for args in ([], ["--pdf-markitdown"]):
    a = Answer(book, args=args)
    assert a.ok and a.text.count("lazy dog") == 350 * 30 and not a.warnings, a.error or a.said

# The limit is still there and says what it is.
a = Answer(book, args=["--pdf-markitdown"], code="runner.MAX_PDF_CHARS = 1_000")
if version("markitdown") in ("0.1.6", "0.1.7", "0.1.8", "0.1.9"):
    assert a.ok, a  # these have no limits
else:
    assert a.result["error_type"] == "limit" and "more than 1,000 characters" in a.error and not a.written, a

# A Word file with a picture of 40 MB, and one that packs 500 to 1 as a blank bitmap does.
fixture = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "test-files", "fixtures", "plain.docx")
for name, picture in (("random.docx", os.urandom(40 * 1024 * 1024)), ("blank.docx", b"\0" * 40 * 1024 * 1024)):
    made = io.BytesIO()
    with zipfile.ZipFile(fixture) as old, zipfile.ZipFile(made, "w", zipfile.ZIP_DEFLATED, compresslevel=1 if name == "random.docx" else 9) as new:
        for member in old.namelist():
            new.writestr(member, old.read(member))
        new.writestr("word/media/image1.bmp", picture)
    a = Answer(save(name, made.getvalue()))
    assert a.ok and "Plain Doc" in a.text, a

# 1 MB that unpacks to 1 GB, against a guard made small. It must end the process with an answer, not the system.
packer = zlib.compressobj(9)
greedy = b"".join(packer.compress(b" " * 1_000_000) for _ in range(1000)) + packer.flush()
start = pdf([""])
body = zlib.compress(b"BT /F1 9 Tf 12 TL 40 760 Td  ET")
assert start.count(body) == 1
start = start.replace(b"<</Length %d/Filter/FlateDecode>>\nstream\n" % len(body) + body, b"<</Length %d/Filter/FlateDecode>>\nstream\n" % len(greedy) + greedy)
if sys.platform != "win32":  # no guard there
    before = set(os.listdir(sys.argv[2]))
    made = io.BytesIO()
    with zipfile.ZipFile(made, "w") as archive:
        archive.writestr("greedy.pdf", start)
    for name, data in (("greedy.pdf", start), ("greedy.zip", made.getvalue())):
        path = save(name, data)
        a = Answer(path)
        assert not a.written and "unpacks to more than" in a.error + a.said, a
        # The same without that check, for whatever else takes too much.
        a = Answer(path, code="runner._memory_limit = lambda ext: 600 * 1024 * 1024\nrunner._sibling('pdf_engine').refuse_greedy = lambda path: None",
                   env={"TMPDIR": sys.argv[2]})
        assert not a.ok and a.result["error_type"] == "memory" and "memory" in a.error and not a.written, a
    left = set(os.listdir(sys.argv[2])) - before - {"greedy.pdf", "greedy.zip"}
    assert not left, f"the guard left files behind: {left}"
print("ok")
