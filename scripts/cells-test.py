"""A workbook's cells come out as they are (MD-27).

Run by scripts/functional-test.mjs with the test environment's Python: cells-test.py <runner.py> <folder>
It goes through all cases and names each fault; the last line says how many there are.
"""
import datetime
import io
import os
import sys
import zipfile

import openpyxl

from runner_cli import Answer, save

faults = []
cases = []


def workbook(rows):
    book = openpyxl.Workbook()
    for row in rows:
        book.active.append(row)
    for cell in (c for row in book.active.iter_rows() for c in row):
        if isinstance(cell.value, str) and cell.value.startswith("#"):
            cell.data_type = "e"  # the result of a formula that failed
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def table(text):
    return [line for line in text.splitlines() if line.startswith("|")]


def case(name, rows, expected):
    cases.append(name)
    a = Answer(save(name + ".xlsx", workbook(rows)))
    got = table(a.text)
    if got[:1] + got[2:] != expected:
        faults.append(name)
        print(f"{name}: expected {expected}, got {got}", file=sys.stderr)


case("numbers keep their digits", [["Share", "Sum", "Count"], [0.123456789, 1234567.891, 98765432101234], [1.5, 20.25, 3]],
     ["| Share | Sum | Count |", "| 0.123456789 | 1234567.891 | 98765432101234 |", "| 1.5 | 20.25 | 3 |"])
case("no digits that Excel does not have", [["Sum"], [0.1 + 0.2], [-0.0001]], ["| Sum |", "| 0.3 |", "| -0.0001 |"])
case("an empty cell is empty and changes no other", [["Item", "Count"], ["Bolts", 5], ["Nuts", None], [None, 7]],
     ["| Item | Count |", "| Bolts | 5 |", "| Nuts |  |", "|  | 7 |"])
case("words that look like nothing stay", [["State"], ["N/A"], ["NA"], ["None"], ["null"], ["NaN"], ["open"]],
     ["| State |", "| N/A |", "| NA |", "| None |", "| null |", "| NaN |", "| open |"])
case("text that looks like a number stays", [["Zip", "Part"], ["02134", "1E5"], ["00501", "2.10"]],
     ["| Zip | Part |", "| 02134 | 1E5 |", "| 00501 | 2.10 |"])
case("the first row stays as written", [["Year", "Year", None, 2026], [1, 2, 3, 4]], ["| Year | Year |  | 2026 |", "| 1 | 2 | 3 | 4 |"])
case("a day has no time", [["When"], [datetime.date(2026, 5, 1)], [datetime.datetime(2026, 5, 1, 14, 30)]],
     ["| When |", "| 2026-05-01 |", "| 2026-05-01 14:30:00 |"])
case("one cell stays one cell", [["Note", "Next"], ["a|b", "x"], ["one\ntwo", "y"]],
     ["| Note | Next |", "| a\\|b | x |", "| one<br>two | y |"])
# GitHub renders these three backslashes as the one in the cell; with two it drops the backslash (tried 2027-01-01).
case("a backslash before a bar stays", [["Path", "Next"], ["a\\|b", "x"]], ["| Path | Next |", "| a\\\\\\|b | x |"])
case("a failed formula is no empty cell", [["Rate"], ["#DIV/0!"], [2]], ["| Rate |", "| #ERROR |", "| 2 |"])

# The same inside a ZIP file, which takes another way to the converter.
cases.append("inside a ZIP file")
packed = io.BytesIO()
with zipfile.ZipFile(packed, "w") as archive:
    archive.writestr("stock.xlsx", workbook([["Zip", "Sum"], ["02134", 1234567.891], ["N/A", None]]))
a = Answer(save("stock.zip", packed.getvalue()))
if table(a.text) != ["| Zip | Sum |", "| --- | --- |", "| 02134 | 1234567.891 |", "| N/A |  |"]:
    faults.append("inside a ZIP file")
    print(f"inside a ZIP file: got {table(a.text)}", file=sys.stderr)

# An environment that is only half there: whatever Excel needs, a Word file converts without it.
NO_PANDAS = "sys.modules['pandas'] = None"
MOVED = "import markitdown.converters as c; sys.modules['markitdown.converters._xlsx_converter'] = None; del c._xlsx_converter"
WORD = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "test-files", "fixtures", "plain.docx")
for name, code in (("Word without pandas", NO_PANDAS), ("Word when the Excel module has moved", MOVED)):
    cases.append(name)
    a = Answer(WORD, code=code)
    if not a.ok or "# Plain Doc" not in a.text:
        faults.append(name)
        print(f"{name}: {a}", file=sys.stderr)
cases.append("Excel without pandas is an error")
a = Answer(save("half.xlsx", workbook([["Sum"], [1234567.891]])), code=NO_PANDAS)
print(f"Excel without pandas: {a}", file=sys.stderr)
if a.ok or a.written:
    faults.append("Excel without pandas is an error")

if faults:
    sys.exit(f"{len(faults)} of {len(cases)} cases are wrong: {', '.join(faults)}")
print("ok")
