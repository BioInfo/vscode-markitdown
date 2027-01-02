# Test files

All text in these files is made up for testing. Nothing comes from anybody else, so they are under this project's licence (MIT).
What each one must give: `scripts/expectations.mjs`.

`scripts/make-fixtures.py` makes the files marked "script" (its first lines name what it needs). It was run on Linux arm64.

| File | What it is | How it was made |
|---|---|---|
| `Relatório de café.htm` | HTML page with Portuguese, Greek and Japanese text, a table and a list; spaces and accents in the name | script, written as text |
| `awkward.xlsx` | Workbook with values that are easily damaged: leading zeros, long numbers, N/A, a bar, a line break, an empty cell | openpyxl, by hand |
| `sales.xls` | Excel 97-2003 workbook (BIFF8), two sheets with accents, Greek and Japanese | script, xlwt 1.3.0 |
| `field-report.pdf` | PDF, three pages: headings, paragraphs, a ruled table | script, reportlab 5.0.0 with parts of the DejaVu Sans (Bitstream Vera licence) and Droid Sans Fallback (Apache 2.0) fonts inside |
| `voyage.epub` | EPUB 3 book, two chapters, a table | script, written as text and zipped |
| `analysis.ipynb` | Jupyter notebook with a text cell, two code cells and their outputs | script, written as JSON |
| `outlook.msg` | Outlook message (MS-OXMSG) with one recipient; the addresses are example.com | script, extract-msg 0.55.0 (`OleWriter`). Not saved by Outlook itself |
| `photo.jpg` | 320x200 picture with words drawn on it, and two EXIF fields | script, Pillow 12.3.0 |
| `scan.jpeg` | 240x160 picture with words drawn on it | script, Pillow 12.3.0 |
| `badge.gif` | 200x120 GIF with two frames | script, Pillow 12.3.0 |
| `speech.wav`, `greeting.mp3`, `memo.m4a` | One spoken English sentence each (2 to 3 s), with title and artist tags | script, espeak-ng and ffmpeg |
| `bundle.zip` | A CSV and a web page, and in the folder `minutes/` a Word file and a JSON file | script, python-docx 1.2.0 and zipfile |
| `plain.docx`, `with_image.docx`, `sheet.xlsx`, `deck.pptx`, `doc.pdf`, `page.html`, `data.csv`, `data.json`, `data.xml`, `pic.png` | Small files of each type | made for this project before the script |

The script gives the same bytes again with the same versions, except `outlook.msg`, which carries the time it was made.
