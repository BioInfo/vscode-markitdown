"""PDFs through python/pdf_engine.py: nothing is lost without a word, nothing is fetched, bad files end cleanly.

Run by scripts/functional-test.mjs with the test environment's Python: pdf-engine-test.py <runner.py> <folder>
"""
import glob
import importlib.metadata
import importlib.util
import os
import sys
import types
import zlib

runner_path, folder = sys.argv[1:3]
root = os.path.dirname(os.path.dirname(os.path.abspath(runner_path)))
spec = importlib.util.spec_from_file_location("pdf_engine", os.path.join(root, "python", "pdf_engine.py"))
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)


def pdf(name, *pages, extra=b""):
    """Each page is (content, picture over the whole page?) or a ready stream object as bytes."""
    objects = [b"<</Type/Catalog/Pages 2 0 R>>", None, b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
               b"<</Type/XObject/Subtype/Image/Width 8/Height 8/ColorSpace/DeviceGray/BitsPerComponent 8/Length 64>>\nstream\n"
               + bytes(range(0, 256, 4)) + b"\nendstream"]
    kids = []
    for content, picture in pages:
        if isinstance(content, str):
            body = content.encode() + (b"\nq 612 0 0 792 0 0 cm /P Do Q" if picture else b"")
            content = b"<</Length %d>>\nstream\n%s\nendstream" % (len(body), body)
        objects.append(content)
        objects.append(b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents %d 0 R"
                       b"/Resources<</Font<</F 3 0 R>>/XObject<</P 4 0 R>>>>%s>>" % (len(objects), extra))
        kids.append(b"%d 0 R" % len(objects))
    objects[1] = b"<</Type/Pages/Count %d/Kids[%s]>>" % (len(kids), b" ".join(kids))
    out, offsets = b"%PDF-1.4\n", []
    for n, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (n, body)
    table = b"".join(b"%010d 00000 n \n" % o for o in offsets)
    out += b"xref\n0 %d\n0000000000 65535 f \n%strailer\n<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % (
        len(objects) + 1, table, len(objects) + 1, len(out))
    path = os.path.join(folder, name)
    with open(path, "wb") as f:
        f.write(out)
    return path


def text(s, x=72, y=700, turned=False):
    return f"BT /F 11 Tf {'0 1 -1 0' if turned else '1 0 0 1'} {x} {y} Tm ({s}) Tj ET\n"


def packed(data, layers=1):
    for _ in range(layers):
        data = zlib.compress(data, 9)
    return b"<</Length %d/Filter[%s]>>\nstream\n%s\nendstream" % (len(data), b"/FlateDecode" * layers, data)


def failure(path):
    try:
        engine.convert(path)
    except engine.EngineFailed as e:
        return e.kind, e.use_markitdown, e.reason
    raise AssertionError(f"{path} was converted")


# These need no LiteParse.
assert engine._pages([4]) == "page 4"
assert engine._pages([4, 5]) == "pages 4 and 5"
assert engine._pages([6, 5, 4, 9]) == "pages 4 to 6 and 9"
for dollars in ("$$", "a $$ b", "$$x$$", "$$$", "rated $$ or $$$, from $5 to $9", "$", "$$\\alpha$$"):
    engine._escape_prices(dollars)  # two in a row ended the whole PDF: "string index out of range"
assert engine._escape_prices("$$x$$") == "$$x$$", "a formula between two dollars stays"
prices = "between $3 (low) and x$ (high)"
assert engine._escape_prices(prices) == "between \\$3 (low) and x\\$ (high)", engine._escape_prices(prices)
for same in ("It costs $5, that costs $10 more.", "the state $h_{t}$ costs $5 and $x$ too", "$\\alpha =0.3$ of $10^{6}$"):
    assert engine._escape_prices(same) == same, engine._escape_prices(same)

band = [[[(0, "SNLI")], [(50, "89.3"), (80, "89.5")]], [[(0, "SRL")], [(50, "84.6"), (80, "84.8")]]]
heading = [[[(0, "Task")], [(0, "first second")]]]
assert engine._table([heading, band]) == ["| Task | first second |  |", "|---|---|---|", "| SNLI | 89.3 | 89.5 |", "| SRL | 84.6 | 84.8 |"]
band[1][1][1] = (45, "84.8")  # not below the number above it
assert engine._table([heading, band])[2] == "| SNLI | 89.3 89.5 |"

box = types.SimpleNamespace(text="\\", x=10, y=10, width=5, height=9)
cell = types.SimpleNamespace(text="\\", text_item_indices=[0])
assert engine._words(cell, [box])[1] == [(0, 10.0, "\\")]  # a cell with only a backslash (met in arXiv 2002.05709)

spaces = b" " * 400_000_000
for layers in (1, 2):
    path = pdf(f"greedy{layers}.pdf", (packed(spaces, layers), False))
    try:
        engine.refuse_greedy(path)
        raise AssertionError(f"400 MB in {os.path.getsize(path)} bytes, packed {layers} times, was let through")
    except engine.EngineFailed as e:
        assert (e.kind, e.use_markitdown) == ("greedy", False) and "300 MB" in e.reason, e.reason
engine.refuse_greedy(pdf("honest.pdf", (packed(spaces[:100_000_000]), False)))
del spaces

real_version = importlib.metadata.version
importlib.metadata.version = lambda name: "2.0.0" if name == "liteparse" else real_version(name)
for wanted, setup in (("not installed", None), ("2.26.0 is needed", object)):
    kept = sys.modules.get("liteparse")
    if setup is None:
        def missing(name):
            raise importlib.metadata.PackageNotFoundError(name)
        importlib.metadata.version = missing
    else:
        importlib.metadata.version = lambda name: "2.0.0"
        sys.modules["liteparse"] = type(sys)("liteparse")
        sys.modules["liteparse"].LiteParse = setup
    try:
        engine.convert(path)
        raise AssertionError("converted without the right LiteParse")
    except engine.EngineUnavailable as e:
        assert wanted in str(e), e
    finally:
        sys.modules.pop("liteparse", None)
        if kept:
            sys.modules["liteparse"] = kept
importlib.metadata.version = real_version

try:
    real_version("liteparse")
except importlib.metadata.PackageNotFoundError:
    named = [f for f in glob.glob(os.path.join(root, "src", "**", "*.ts"), recursive=True) if "liteparse==" in open(f, encoding="utf-8").read()]
    assert not named, f"{named[0]} installs LiteParse, and this environment has none"
    print("LiteParse is not installed and not yet asked for: the files were not converted")
    print("ok")
    sys.exit(0)

files = os.path.join(root, "test-files", "pdf")
os.environ["LITEPARSE_TABLE_MODEL"] = os.path.join(folder, "none.onnx")
fed = os.path.join(files, "fed-balance-sheet.pdf")
md, warnings = engine.convert(fed)
assert "LITEPARSE_TABLE_MODEL" not in os.environ
for row in ("| Gold certificates | $ 11,037 | $ 11,037 |", "| Coin | 1,209 | 1,232 |", "| Other loans | 11,450 | 33,853 |", "| Other deposits | 227,160 | 264,593 |"):
    assert row in md, f"{row} is missing"
md, _ = engine.convert(os.path.join(files, "nist-parameters.pdf"))
for row in ("| 1753 | 1753 | 1753 |", "| 39 | 49 | 60 |", "| 78 | 196 | 120 |"):
    assert row in md, f"{row} is missing"

md, _ = engine.convert(os.path.join(files, "nist-risk-tolerance.pdf"))
assert "\n**1.2.2 Risk Tolerance**\n\nWhile the AI RMF can be used to prioritize risk," in md and "|" not in md, md[:400]

from liteparse import LiteParse  # noqa: E402

plain = LiteParse(output_format="markdown", quiet=True, ocr_enabled=False).parse(fed).text
assert "| Coin | 1,209 | 1,232 |" not in plain, "LiteParse splits these rows itself now: _split_melted_rows can go"

written = [(text(f"This page says {w}."), False) for w in ("apples", "pears", "plums")]
scan = ("", True)
md, warnings = engine.convert(pdf("mixed.pdf", *written, scan, scan, scan))
assert warnings == ["3 of 6 pages are scans and have no text (pages 4 to 6)."], warnings
assert "apples" in md and "plums" in md and "-----" not in md and "![" not in md, md
assert engine.convert(pdf("scan.pdf", scan, scan)) == ("", ["All 2 pages are scans and have no text. Text in pictures is not read yet."])
assert engine.convert(pdf("blank.pdf", written[0], ("", False)))[1] == []

pages = [(text("Yearly report of the harbour", y=760) + text(f"Chapter {w} tells what happened there.") + text(f"The {w} end.", y=680), False)
         for w in ("one", "two", "three", "four", "five")]
path = pdf("headers.pdf", *pages)
without, with_headers = engine.convert(path, headers=False)[0], engine.convert(path)[0]
assert "Yearly report" not in without and "Chapter three" in without, without
assert with_headers.count("Yearly report") == 5, with_headers

upright = "".join(text(f"Line {n} of a page that is read from left to right.", y=720 - 16 * n) for n in range(12))
turned = "".join(text(s, 200 + 40 * n, 300, turned=True) for n, s in enumerate(("Memorized secret", "Look-up secret", "Out of band")))
path = pdf("sideways.pdf", (upright + turned, False))
md, _ = engine.convert(path)
assert "Line 11" in md and all(s in md for s in ("Memorized secret", "Look-up secret", "Out of band")), md
assert "Look-up secret" not in LiteParse(output_format="markdown", quiet=True, ocr_enabled=False).parse(path).text, (
    "LiteParse keeps sideways text itself now: _sideways can go")

md, _ = engine.convert(pdf("prices.pdf", (text("between $3 \\(low\\) and x$ \\(high\\)"), False)))
assert "between \\$3 (low) and x\\$ (high)" in md, md

link = b"/Annots[<</Type/Annot/Subtype/Link/Rect[70 695 300 712]/A<</S/URI/URI(https://example.com/a)>>>>]"
md, _ = engine.convert(pdf("link.pdf", (text("Read the manual"), False), extra=link))
assert "](https://example.com/a)" in md, md

kind, old_way, reason = failure(os.path.join(files, "locked.pdf"))
assert (kind, old_way) == ("password", False) and "password" in reason, reason
with open(fed, "rb") as f:
    half = f.read()[:20000]
for name, body in (("half.pdf", half), ("empty.pdf", b"")):
    path = os.path.join(folder, name)
    with open(path, "wb") as f:
        f.write(body)
    kind, old_way, reason = failure(path)
    assert (kind, old_way) == ("damaged", bool(body)), (name, kind, old_way, reason)
assert failure(os.path.join(folder, "greedy1.pdf"))[0] == "greedy"
print("ok")
