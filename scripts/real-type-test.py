"""A file whose name says another type, or none, converts as what it is. functional-test.mjs runs this: real-type-test.py <runner.py> <folder>

magika, which markitdown asks for the type, is switched off here: the package we ship has none.
"""
import importlib.util
import os
import shutil
import subprocess
import sys
import json
import zipfile

runner, folder = sys.argv[1], sys.argv[2]
fixtures = os.path.join(os.path.dirname(os.path.dirname(runner)), "test-files", "fixtures")
WITHOUT_MAGIKA = """
import sys, types
magika = types.ModuleType("magika")
class Unknown: status = "unknown"
class Magika:
    def identify_stream(self, stream): return Unknown()
magika.Magika = Magika
sys.modules["magika"] = magika
sys.argv = sys.argv[1:]
import runpy
runpy.run_path(sys.argv[0], run_name="__main__")
"""
wrong = []


def convert(path):
    target = path + ".md"
    r = subprocess.run([sys.executable, "-I", "-X", "utf8", "-c", WITHOUT_MAGIKA, runner, "convert", path, target], capture_output=True, text=True, encoding="utf-8")
    answer = json.loads(next(line for line in r.stdout.splitlines() if line.startswith("RESULT:"))[7:])
    text = None
    if os.path.exists(target):
        with open(target, encoding="utf-8") as fh:
            text = fh.read()
    return text, answer


def check(ok, what):
    if not ok:
        wrong.append(what)
        print("WRONG", what)


def put(source, name):
    path = os.path.join(folder, name)
    shutil.copy(os.path.join(fixtures, source), path)
    return path


for source, ext, says in (
    ("plain.docx", ".xlsx", "a Word file (.docx)"), ("plain.docx", ".pptx", "a Word file (.docx)"),
    ("sheet.xlsx", ".docx", "an Excel file (.xlsx)"), ("sheet.xlsx", ".xls", "a newer Excel file (.xlsx)"),
    ("deck.pptx", ".docx", "a PowerPoint file (.pptx)"),
):
    right, _ = convert(put(source, "right" + os.path.splitext(source)[1]))
    text, answer = convert(put(source, "named" + ext))
    check(right and text == right, f"{source} named {ext}: {answer}")
    check(answer.get("warnings", [""])[:1] == [f"This {ext} file is really {says} and was converted as one."], f"{source} named {ext} says so: {answer.get('warnings')}")
    _, answer = convert(put(source, "right" + os.path.splitext(source)[1]))
    check(not any("really" in w for w in answer["warnings"]), f"{source} under its own name: {answer['warnings']}")

# No type in the name: the extension takes such files only out of a ZIP.
names = ["plain.docx", "sheet.xlsx", "deck.pptx", "sales.xls", "outlook.msg", "field-report.pdf", "page.html"]
for source in names:
    answers = []
    for inside in (source, "without"):
        path = os.path.join(folder, "one.zip")
        with zipfile.ZipFile(path, "w") as z:
            z.write(os.path.join(fixtures, source), inside)
        text, answer = convert(path)
        answers.append((text and text.replace(source, "without"), [w.replace(source, "without") for w in answer.get("warnings", [answer.get("error")])]))
    check(answers[0][0] and answers[0] == answers[1], f"{source} without a type inside a ZIP: {answers[1][1]}, {str(answers[1][0])[:80]!r}")

# What is no Office file stays refused, and prose stays prose.
with zipfile.ZipFile(os.path.join(folder, "other.docx"), "w") as z:
    z.writestr("notes.txt", "hello")
text, answer = convert(os.path.join(folder, "other.docx"))
check(text is None and answer["error_type"] == "corrupt", f"a ZIP file named .docx: {answer}")
# A damaged list of contents. Up to Python 3.13 is_zipfile says yes, and opening it fails; from 3.14 on it says no. Both messages say damaged.
with open(os.path.join(fixtures, "plain.docx"), "rb") as fh:
    data = fh.read()
at = data.index(b"PK\x01\x02")
damaged = data[:at] + b"XXXX" + data[at + 4:]
path = os.path.join(folder, "damaged.docx")
with open(path, "wb") as fh:
    fh.write(damaged)
opens = sys.version_info < (3, 14)
check(zipfile.is_zipfile(path) == opens, "control: it looks like a ZIP file to an older Python only")
DAMAGED = ("This .docx file could not be read. It is probably damaged." if opens
           else "This .docx file is damaged or not really a .docx (it is not a valid Office/zip container).")
text, answer = convert(path)
check(text is None and answer["error_type"] == "corrupt" and DAMAGED in answer["error"], f"a damaged .docx: {answer}")
with zipfile.ZipFile(os.path.join(folder, "holds.zip"), "w") as z:
    z.writestr("fine.txt", "river")
    z.writestr("bad.docx", damaged)
    z.writestr("bad", damaged)
text, answer = convert(os.path.join(folder, "holds.zip"))
said = " ".join(answer.get("warnings", []))
check(text and "river" in text, "the rest of the ZIP converts")
check(f"bad.docx: {DAMAGED}" in said, f"a damaged .docx inside a ZIP: {said}")
check("bad: Files of this type are not converted." in said and "Bad magic" not in said.partition("bad: ")[2], f"and one without a type: {said}")

# Text under a name that says nothing to us is text. What is neither is left out and named.
plain = {"README": "One, two; three.\nWrite <html> in a sentence.", "Makefile": "all:\n\techo river", "run.sh": "#!/bin/sh\necho stone",
         "conf.toml": "[garden]\nsize = 3", "main.rs": "fn main() {}", "umlaut": "Gärten für Zürich", "app.js": "let a = 1;", "s.css": "a { color: red }"}
FEED = '<?xml version="1.0"?><rss version="2.0"><channel><title>News</title><item><title>First</title></item></channel></rss>'
with zipfile.ZipFile(os.path.join(folder, "plain.zip"), "w") as z:
    for name, body in plain.items():
        z.writestr(name, body)
    z.writestr("feed.rss", FEED)
    z.writestr("noise", bytes(range(256)) * 20)
    z.writestr("noise.dat", bytes(range(256)) * 20)
text, answer = convert(os.path.join(folder, "plain.zip"))
if os.name == "nt":
    # The Windows registry calls .js no text. Only an installed Python asks it, and that one has magika, which this test takes away.
    del plain["app.js"]
for name, body in plain.items():
    check(text and body in text, f"{name} inside a ZIP comes out as it is")
check(text and "## First" in text, "a news feed stays one")
said = " ".join(answer.get("warnings", []))
check("noise:" in said and "noise.dat:" in said, f"what is no text is left out and named: {said}")
check(text and "\x01" not in text, "and is not in the text")

print(f"{len(wrong)} wrong" if wrong else "ok")
sys.exit(1 if wrong else 0)
