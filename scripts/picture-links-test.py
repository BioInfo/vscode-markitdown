"""A picture that is left out leaves its description, never a link that leads nowhere (MD-26).

Run by scripts/functional-test.mjs with the test environment's Python: picture-links-test.py <runner.py> <folder>
"""
import io
import os
import re
import sys
import zipfile

import pptx

from runner_cli import Answer, save

FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "test-files", "fixtures")
PNG = open(os.path.join(FIXTURES, "pic.png"), "rb").read()
faults, cases = [], []


def case(name, file, data, holds, lacks=r"!\[", **options):
    cases.append(name)
    a = Answer(save(file, data), **options)
    missing = [words for words in holds if words not in a.text]
    if not a.ok or missing or re.search(lacks, a.text):
        faults.append(name)
        print(f"{name}: missing {missing}, got {a}", file=sys.stderr)


def fixture(name):
    with open(os.path.join(FIXTURES, name), "rb") as fh:
        return fh.read()


def slides():
    deck = pptx.Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[6])
    for name, words in (("Picture 4", ""), ("Picture 5", "A red field (left)")):
        picture = slide.shapes.add_picture(io.BytesIO(PNG), 0, len(slide.shapes) * 1000000)
        picture.name = name
        picture._element.nvPicPr.cNvPr.set("descr", words)
    slide.shapes.add_textbox(0, 3000000, 1000000, 1000000).text_frame.text = "Words below"
    out = io.BytesIO()
    deck.save(out)
    return out.getvalue()


def book():
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as new, zipfile.ZipFile(os.path.join(FIXTURES, "voyage.epub")) as old:
        for name in old.namelist():
            data = old.read(name)
            if re.search(r"(?i)\.x?html?$", name):
                data = data.replace(b"</body>", b'<p><img src="images/map (1).png" alt="The map"/>'
                                                b'<img src="https://example.org/a.png" alt="Online"/></p></body>')
            new.writestr(name, data)
    return out.getvalue()


INSIDE = b'<p>Hi</p><img alt="A red field" src="data:image/png;base64,AAAA"><img src="data:image/png;base64,AAAA">'
case("a picture inside a web page", "inside.html", INSIDE, ["[Picture: A red field]", "[Picture]"])
case("a picture beside a web page keeps its link", "beside.html", b'<img src="images/a.png" alt="Beside">',
     ["![Beside](images/a.png)"], lacks="Picture")
case("Word", "with.docx", fixture("with_image.docx"), ["[Picture"])
case("PowerPoint, each picture on a line of its own", "deck.pptx", slides(), ["\n[Picture]\n", "\n[Picture: A red field (left)]\n", "\nWords below"])
case("brackets in a description", "brackets.html", b'<img alt="Figure [2] of 3" src="data:image/png;base64,AAAA">', ["[Picture: Figure [2] of 3]"])
case("EPUB, where only links into the book are dead", "book.epub", book(), ["[Picture: The map]", "![Online](https://example.org/a.png)"],
     lacks=r"images/map")
keep = ["--keep-data-uris"]
case("kept pictures in a web page", "kept.html", INSIDE, ["![A red field](data:image/png;base64,AAAA)"], lacks=r"\[Picture[:\]]", args=keep)
case("an EPUB with kept pictures has no dead links either", "kept.epub", book(), ["[Picture: The map]"], lacks=r"images/map", args=keep)
case("kept pictures in PowerPoint", "kept.pptx", slides(), ["![A red field (left)](data:image/png;base64,"], lacks=r"\[Picture[:\]]", args=keep)

if faults:
    sys.exit(f"{len(faults)} of {len(cases)} cases are wrong: {', '.join(faults)}")
print("ok")
