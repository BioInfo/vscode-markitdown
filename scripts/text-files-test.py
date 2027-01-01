"""Letters and columns of text files (MD-13).

Run by scripts/functional-test.mjs with the test environment's Python: text-files-test.py <runner.py> <folder>
"""
import json
import sys

from runner_cli import Answer, save

GUESS = "which is a guess"


def convert(name, data, **options):
    answer = Answer(save(name, data), **options)
    assert answer.ok, f"{name}: {answer}"
    return answer


# Excel's plain CSV on a French Windows. Until 0.5.0: "Lefčvre;Hélčne", with a success message.
a = convert("french.csv", "Nom;Prénom;Ville\r\nLefèvre;Hélène;Besançon\r\n".encode("cp1252"))
assert "| Lefèvre | Hélène | Besançon |" in a.text, a
assert "Western European" in a.said and GUESS in a.said, a
a = convert("spanish.csv", "Nombre,Ciudad\nPeña,Málaga\n".encode("cp1252"))
assert "| Peña | Málaga |" in a.text, a

# The first accent after 64 KB.
rows = "".join(f"{n},plain english words here\n" for n in range(4000))
for codec, guessed in (("utf-8", False), ("cp1252", True)):
    a = convert(f"late-{codec}.csv", f"id,text\n{rows}4001,café\n".encode(codec))
    assert "| 4001 | café |" in a.text and (GUESS in a.said) == guessed, a.said
a = convert("late.json", json.dumps({"a": "x" * 70000, "b": "naïve"}, ensure_ascii=False).encode("cp1252"))
assert "naïve" in a.text, a.said

# Marks and declarations are not guesses.
for name, data in (
    ("mark8.csv", "stadt,land\nKöln,Österreich\n".encode("utf-8-sig")),
    ("mark16.csv", b"\xff\xfe" + "stadt,land\nKöln,Österreich\n".encode("utf-16-le")),
    ("mark16be.csv", b"\xfe\xff" + "stadt,land\nKöln,Österreich\n".encode("utf-16-be")),
    ("plain8.csv", "stadt,land\nKöln,Österreich\n".encode("utf-8")),
):
    a = convert(name, data)
    assert a.text.startswith("| stadt | land |") and "| Köln | Österreich |" in a.text and not a.warnings, a
a = convert("declared.xml", '<?xml version="1.0" encoding="windows-1251"?>\n<a>Привет мир</a>'.encode("cp1251"))
assert "Привет мир" in a.text and not a.warnings, a
a = convert("declared.html", '<html><head><meta charset="iso-8859-1"></head><body><p>Übergröße “neu”</p></body></html>'.encode("cp1252"))
assert "Übergröße “neu”" in a.text and not a.warnings, a
a = convert("mark16.html", b"\xfe\xff" + "<html><body><p>Übergröße</p></body></html>".encode("utf-16-be"))
assert "Übergröße" in a.text, a
a = convert("undeclared.html", "<html><body><p>déjà vu à Orléans</p></body></html>".encode("cp1252"))
assert "déjà vu à Orléans" in a.text and GUESS in a.said, a
book = {"nbformat": 4, "nbformat_minor": 5, "metadata": {}, "cells": [{"cell_type": "markdown", "metadata": {}, "source": ["# Résumé"]}]}
a = convert("book.ipynb", json.dumps(book, ensure_ascii=False).encode("utf-8-sig"))
assert "# Résumé" in a.text, a

# One damaged letter must not turn all the others into "Ã©".
a = convert("damaged.csv", "a,b\né,è\nà,ù\n".encode("utf-8") + b"x,\xe9\n")
assert "| é | è |" in a.text and "1 letter" not in a.said and "One letter is damaged" in a.said, a

# Not Western: the computer's language decides, else markitdown's own guess, as before, and it says so.
japanese = "名前,都市\nテスト,東京\n山田太郎,大阪府大阪市\nデータ,これは日本語の文章です。\n"
WINDOWS = sys.platform == "win32"  # there the code page is the system's, whatever the environment says
for env in [None] if WINDOWS else [{"LC_ALL": "ja_JP.UTF-8"}, None]:
    a = convert("japanese.csv", japanese.encode("cp932"), env=env)
    assert "| テスト | 東京 |" in a.text and GUESS in a.said, f"{env}: {a}"
if not WINDOWS:
    a = convert("polish.csv", "imię,miasto\nZażółć,Łódź\n".encode("cp1250"), env={"LC_ALL": "pl_PL.UTF-8"})
    assert "| Zażółć | Łódź |" in a.text and "Central European" in a.said, a
    a = convert("french-on-japanese.csv", "nom,ville\nLefèvre,Orléans\n".encode("cp1252"), env={"LC_ALL": "ja_JP.UTF-8"})
    assert "| Lefèvre | Orléans |" in a.text, a

# Columns: name, text, the lines the table must have.
for name, text, lines in (
    ("decimal.csv", "Artikel;Preis\nApfel;1,50\nBirne;2,75\n", ["| Artikel | Preis |", "| Apfel | 1,50 |"]),
    ("only-decimals.csv", "1,5;2,5\n3,5;4,5\n", ["| 1,5 | 2,5 |", "| 3,5 | 4,5 |"]),
    ("comma-inside.csv", "Name;Ort\nSmith, John;Paris\nDoe, Jane;Rome\n", ["| Name | Ort |", "| Smith, John | Paris |"]),
    ("quoted.csv", 'Name;Text\nA;"eins; zwei"\nB;"sagt ""ja"""\n', ["| A | eins; zwei |", '| B | sagt "ja" |']),
    ("tabs.csv", "a\tb\n1,5\tx;y\n2\tz\n", ["| a | b |", "| 1,5 | x;y |"]),
    ("sep.csv", "sep=;\na;b\n1;2\n", ["| a | b |", "| 1 | 2 |"]),
    ("bank.csv", "Kontoauszug Nr. 5\n\nDatum;Betrag;Zweck\n01.02.2026;1,50;Brot\n02.02.2026;-3,00;Milch, Eier\n",
     ["| Datum | Betrag | Zweck |", "| 02.02.2026 | -3,00 | Milch, Eier |"]),
    ("tags.csv", "name,tags\na,x;y\nb,z;w\nc,q;r\n", ["| name | tags |", "| a | x;y |"]),
    ("quoted-comma.csv", 'a,b\n"1,5",2\n', ["| a | b |", "| 1,5 | 2 |"]),
    ("one-column.csv", "Name\nAnna\nBert\n", ["| Name |", "| Anna |"]),
    ("sentences.csv", "Comment\nGood; cheap\nBad; slow\nfine\n", ["| Comment |", "| Good; cheap |"]),
    # markitdown 0.1.6 cut a row that is longer than the first one.
    ("longer-row.csv", "a,b\n1,2,3\n", ["| 1 | 2 | 3 |"]),
):
    a = convert(name, text.encode())
    for line in lines:
        assert line in a.text.splitlines(), f"{name}: no line {line} in {a}"
    assert not a.warnings, a
print("ok")
