#!/usr/bin/env python3
"""Makes the test files in test-files/fixtures/ that are not made by hand. All text in them is made up for testing.

Needs: xlwt==1.3.0 reportlab==5.0.0 pillow==12.3.0 extract-msg==0.55.0 python-docx==1.2.0
and on the machine: ffmpeg, espeak-ng, the DejaVu Sans and Droid Sans Fallback fonts (Linux).

    uv run --no-project --with xlwt==1.3.0 --with reportlab==5.0.0 --with pillow==12.3.0 \\
        --with extract-msg==0.55.0 --with python-docx==1.2.0 python scripts/make-fixtures.py

The same versions give the same bytes, except the .msg (the library stamps its storages with the time).
"""
import datetime
import io
import json
import struct
import subprocess
import tempfile
import zipfile
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "test-files" / "fixtures"
DEJAVU = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
DROID = "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf"
ZIP_TIME = (2026, 1, 15, 12, 0, 0)
WHEN = datetime.datetime(*ZIP_TIME)


def zip_bytes(entries, stored_first=False):
    """A zip with fixed times. stored_first: the first entry is not compressed (EPUB wants that)."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for i, (name, data) in enumerate(entries):
            info = zipfile.ZipInfo(name, ZIP_TIME)
            info.compress_type = zipfile.ZIP_STORED if stored_first and i == 0 else zipfile.ZIP_DEFLATED
            z.writestr(info, data)
    return buf.getvalue()


def htm():
    (OUT / "Relatório de café.htm").write_text("""<!DOCTYPE html>
<html lang="pt">
<head><meta charset="utf-8"><title>Relatório de café</title></head>
<body>
<h1>Relatório de café</h1>
<p>A colheita de março chegou três semanas mais cedo do que no ano passado.</p>
<h2>Καφές στην Αθήνα</h2>
<p>Ο ελληνικός καφές ψήνεται αργά στο μπρίκι.</p>
<h2>日本の喫茶店</h2>
<p>朝の喫茶店は静かで、コーヒーの香りがします。</p>
<table>
  <tr><th>Origem</th><th>Sacas</th><th>Nota</th></tr>
  <tr><td>São Tomé</td><td>48</td><td>chocolate e figo</td></tr>
  <tr><td>Huíla</td><td>112</td><td>limão</td></tr>
</table>
<ul><li>Torrar às terças-feiras</li><li>Moer só na hora</li></ul>
</body>
</html>
""", encoding="utf-8")


def xls():
    import xlwt

    book = xlwt.Workbook(encoding="utf-8")
    for name, rows in [
        ("Ventes", [["Ville", "Unités", "Prix"], ["Orléans", 41, 19.5], ["Besançon", 7, 22.25], ["Nîmes", 130, 18.75]]),
        ("Πόλεις 都市", [["Πόλη", "都市", "Count"], ["Θεσσαλονίκη", "京都", 12], ["Πάτρα", "札幌", 34]]),
    ]:
        sheet = book.add_sheet(name)
        for r, row in enumerate(rows):
            for c, value in enumerate(row):
                sheet.write(r, c, value)
    book.save(str(OUT / "sales.xls"))


def pdf():
    from reportlab import rl_config
    from reportlab.lib import colors
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    rl_config.invariant = 1
    pdfmetrics.registerFont(TTFont("DejaVu", DEJAVU))
    pdfmetrics.registerFont(TTFont("Droid", DROID))
    styles = getSampleStyleSheet()
    for key in ("Title", "Heading2", "BodyText"):
        styles[key].fontName = "DejaVu"
    h = lambda s: Paragraph(s, styles["Heading2"])
    p = lambda s: Paragraph(s, styles["BodyText"])
    table = Table([["Station", "Herons", "Egrets", "Water (cm)"],
                   ["North pier", "14", "3", "82"],
                   ["Old mill", "9", "11", "47"],
                   ["Salt marsh", "27", "6", "35"],
                   ["Total", "50", "20", "164"]])
    table.setStyle(TableStyle([("FONTNAME", (0, 0), (-1, -1), "DejaVu"), ("GRID", (0, 0), (-1, -1), 0.5, colors.black)]))
    story = [
        Paragraph("Field Report: Winter Bird Count", styles["Title"]),
        h("Summary"),
        p("The count was made on three mornings in January. Herons were seen at every station, "
          "and the salt marsh held more of them than the other two places together."),
        h("Weather"),
        p("The first morning was foggy and the last one was clear with a light wind from the north."),
        PageBreak(),
        h("Counts by station"),
        p("Each number is the highest count of the three mornings."),
        Spacer(1, 12),
        table,
        PageBreak(),
        h("Notes from the observers"),
        p("Zoë and André walked the eastern path. The café at the harbour opens at seven."),
        p("Η ομίχλη σηκώθηκε λίγο μετά τις εννέα."),
        Paragraph('<font name="Droid">冬の湿地にはサギがたくさんいました。</font>', styles["BodyText"]),
    ]
    SimpleDocTemplate(str(OUT / "field-report.pdf"), title="Field Report: Winter Bird Count", author="make-fixtures.py").build(story)


def epub():
    page = ('<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n'
            '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>{0}</title></head><body>\n{1}\n</body></html>\n')
    one = page.format("Le départ", "<h1>Le départ</h1>\n<p>The ferry left Marseille at dawn with forty passengers and one very old bicycle.</p>")
    two = page.format("Άφιξη", "<h1>Άφιξη στον Πειραιά</h1>\n<p>Το πλοίο έφτασε το βράδυ.</p>\n<p>港の明かりがきれいでした。</p>\n"
                      "<table><tr><th>Leg</th><th>Hours</th></tr><tr><td>Marseille to Naples</td><td>19</td></tr>"
                      "<tr><td>Naples to Piraeus</td><td>31</td></tr></table>")
    opf = """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:markitdown-test:voyage</dc:identifier>
    <dc:title>Voyage à la mer Égée</dc:title>
    <dc:creator>Test Author</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-15T12:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="c1" href="one.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="two.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>
"""
    nav = ('<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n'
           '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>'
           '<body><nav epub:type="toc"><ol><li><a href="one.xhtml">Le départ</a></li><li><a href="two.xhtml">Άφιξη</a></li></ol></nav></body></html>\n')
    container = ('<?xml version="1.0"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
                 '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n')
    (OUT / "voyage.epub").write_bytes(zip_bytes([
        ("mimetype", "application/epub+zip"), ("META-INF/container.xml", container), ("OEBPS/content.opf", opf),
        ("OEBPS/nav.xhtml", nav), ("OEBPS/one.xhtml", one), ("OEBPS/two.xhtml", two)], stored_first=True))


def ipynb():
    book = {
        "cells": [
            {"cell_type": "markdown", "id": "intro", "metadata": {}, "source": [
                "# Rainfall in Évora\n", "\n", "Monthly totals for the first quarter. Σύνολο βροχής, 雨の量.\n"]},
            {"cell_type": "code", "id": "sum", "execution_count": 1, "metadata": {},
             "source": ["rain = {'January': 71, 'February': 58, 'March': 44}\n", "print('quarter total', sum(rain.values()))"],
             "outputs": [{"output_type": "stream", "name": "stdout", "text": ["quarter total 173\n"]}]},
            {"cell_type": "code", "id": "max", "execution_count": 2, "metadata": {},
             "source": ["max(rain, key=rain.get)"],
             "outputs": [{"output_type": "execute_result", "execution_count": 2, "metadata": {},
                          "data": {"text/plain": ["'January'"]}}]},
        ],
        "metadata": {"kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
                     "language_info": {"name": "python"}},
        "nbformat": 4, "nbformat_minor": 5,
    }
    (OUT / "analysis.ipynb").write_text(json.dumps(book, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")


def msg():
    """An Outlook message ([MS-OXMSG]) written with extract-msg's OleWriter."""
    from extract_msg.ole_writer import OleWriter

    body = ("Dear Zoë,\r\n\r\nThe quarterly meeting moves to Thursday the 14th at half past nine.\r\n"
            "Καλημέρα σε όλους. よろしくお願いします。\r\n\r\nRenée")
    top = {0x001A: "IPM.Note", 0x0037: "Réunion moved to Thursday", 0x0C1A: "Renée Example", 0x0C1F: "renee@example.com",
           0x0E04: "Zoë Example", 0x1000: body}
    recipient = {0x3001: "Zoë Example", 0x3002: "SMTP", 0x3003: "zoe@example.com"}
    w = OleWriter()

    def storage(path, header, strings, numbers):
        props = header
        for tag, value in numbers:
            props += struct.pack("<IIQ", tag, 6, value)
        for pid, text in strings.items():
            data = text.encode("utf-16le")
            w.addEntry(path + ["__substg1.0_%04X001F" % pid], data)
            props += struct.pack("<IIII", pid << 16 | 0x001F, 6, len(data) + 2, 0)
        w.addEntry(path + ["__properties_version1.0"], props)

    for stream in ("00020102", "00030102", "00040102"):
        w.addEntry(["__nameid_version1.0", "__substg1.0_" + stream], b"")
    w.addEntry(["__recip_version1.0_#00000000"], storage=True)
    storage(["__recip_version1.0_#00000000"], b"\0" * 8, recipient, [(0x30000003, 0), (0x0C150003, 1)])
    # Header: 8 reserved, next recipient, next attachment, recipient count, attachment count, 8 reserved.
    # 0x340D0003 = 0x40000 says the strings are Unicode.
    storage([], struct.pack("<8xIIII8x", 1, 0, 1, 0), top, [(0x340D0003, 0x40000), (0x3FDE0003, 65001)])
    w.write(str(OUT / "outlook.msg"))


def pictures():
    from PIL import Image, ImageDraw, ImageFont

    def draw(size, colour, text):
        image = Image.new("RGB", size, "white")
        d = ImageDraw.Draw(image)
        d.rectangle([10, 10, size[0] - 10, size[1] - 10], outline=colour, width=4)
        d.text((20, size[1] // 2 - 10), text, fill=colour, font=ImageFont.truetype(DEJAVU, 18))
        return image

    exif = Image.Exif()
    exif[0x010E] = "Harbour at low tide"  # ImageDescription
    exif[0x013B] = "make-fixtures.py"     # Artist
    draw((320, 200), "navy", "Harbour at low tide").save(OUT / "photo.jpg", quality=80, exif=exif)
    draw((240, 160), "darkgreen", "Σάρωση 走査").save(OUT / "scan.jpeg", quality=80)
    draw((200, 120), "darkred", "Frame one").save(
        OUT / "badge.gif", save_all=True, append_images=[draw((200, 120), "darkred", "Frame two")], duration=500, loop=0)


def sound():
    with tempfile.TemporaryDirectory() as tmp:
        for name, words, codec in [
            ("speech.wav", "The train to Porto leaves at nine.", ["-ar", "8000", "-ac", "1", "-c:a", "pcm_s16le"]),
            ("greeting.mp3", "Good morning. This is a short test recording.",
             ["-ar", "22050", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "32k"]),
            ("memo.m4a", "Remember to water the lemon tree on Friday.",
             ["-ar", "22050", "-ac", "1", "-c:a", "aac", "-b:a", "32k"]),
        ]:
            raw = Path(tmp) / "raw.wav"
            subprocess.run(["espeak-ng", "-v", "en-gb", "-s", "160", "-w", str(raw), words], check=True)
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(raw), "-fflags", "+bitexact",
                            "-flags:a", "+bitexact", "-metadata", "title=Δοκιμή 録音", "-metadata", "artist=Zoë Example",
                            *codec, str(OUT / name)], check=True)


def archive():
    from docx import Document

    doc = Document()
    doc.core_properties.created = doc.core_properties.modified = WHEN
    doc.add_heading("Minutes of the garden club", level=1)
    doc.add_paragraph("We agreed to plant the pear trees along the south wall in November.")
    raw = io.BytesIO()
    doc.save(raw)
    # python-docx writes the time of the run into the zip entries.
    with zipfile.ZipFile(raw) as z:
        docx = zip_bytes([(n, z.read(n)) for n in z.namelist()])
    (OUT / "bundle.zip").write_bytes(zip_bytes([
        ("prices.csv", "item,price,note\nCrème brûlée,6.50,maison\nμπακλαβάς,4.00,με καρύδια\n抹茶アイス,5.25,季節限定\n"),
        ("welcome.htm", '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Welcome</title></head><body>'
                        "<h1>Welcome to the archive</h1><p>This page sits at the top of the zip file.</p></body></html>"),
        ("minutes/garden.docx", docx),
        ("minutes/members.json", json.dumps({"members": ["Åsa", "Βασίλης", "陽子"]}, ensure_ascii=False) + "\n"),
    ]))


if __name__ == "__main__":
    for make in (htm, xls, pdf, epub, ipynb, msg, pictures, sound, archive):
        make()
        print("made", make.__name__)
