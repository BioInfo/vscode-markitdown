"""How the letters of a text file are stored, and what separates the columns of a CSV file.

markitdown guesses the encoding from the first 64 KB and says nothing about the guess. Here the whole
file decides, in this order: byte order mark, strict UTF-8, the file's own declaration, the code page
of this computer, Windows-1252.
"""
import codecs
import csv
import io
import os
import re
import sys

# Scripts written with single accents between plain letters. In all others nearly every letter is a high byte.
_LATIN = {"cp1250", "cp1252", "cp1254", "cp1257", "cp1258"}
_LANGUAGE_CODEPAGES = {
    "cp1250": "pl cs sk hu sl hr bs ro sq", "cp1251": "ru uk be bg sr mk", "cp1253": "el", "cp1254": "tr az",
    "cp1255": "he", "cp1256": "ar fa ur", "cp1257": "et lv lt", "cp1258": "vi", "cp874": "th",
    "cp932": "ja", "cp949": "ko", "gb18030": "zh",
}
_NAMES = {
    "cp1250": "Central European (Windows-1250)", "cp1251": "Cyrillic (Windows-1251)",
    "cp1252": "Western European (Windows-1252)", "cp1253": "Greek (Windows-1253)",
    "cp1254": "Turkish (Windows-1254)", "cp1255": "Hebrew (Windows-1255)", "cp1256": "Arabic (Windows-1256)",
    "cp1257": "Baltic (Windows-1257)", "cp1258": "Vietnamese (Windows-1258)", "cp874": "Thai (Windows-874)",
    "cp932": "Japanese (Shift-JIS)", "cp949": "Korean (Windows-949)", "gb18030": "Chinese (GB 18030)",
    "cp950": "Chinese (Big5)",
}
# Bytes that Western text hardly ever holds and Japanese and Chinese text is full of.
_NOT_WESTERN = bytes([0x81, 0x83, 0x86, 0x87, 0x88, 0x89, 0x8B, 0x8D, 0x8F, 0x90, 0x98, 0x9B, 0x9D])


def _codec(name):
    try:
        return codecs.lookup(name).name
    except (LookupError, TypeError):
        return None


def _decodes(data, codec):
    try:
        data.decode(codec)
        return True
    except (UnicodeError, LookupError):
        return False


def system_codepage():
    """The code page programs on this computer save plain text in, or None. Python itself runs in UTF-8 mode."""
    if sys.platform == "win32":
        import ctypes

        codec = _codec(f"cp{ctypes.windll.kernel32.GetACP()}")
        return None if codec == "utf-8" else codec
    name = os.environ.get("LC_ALL") or os.environ.get("LC_CTYPE") or os.environ.get("LANG") or ""
    language, _, charset = name.partition(".")
    codec = _codec(charset.partition("@")[0]) if charset else None
    if codec and codec not in ("utf-8", "ascii"):
        return codec
    if language == "zh_TW" or language == "zh_HK":
        return "cp950"
    for codepage, languages in _LANGUAGE_CODEPAGES.items():
        if language[:2] in languages.split():
            return codepage
    return None


def _looks_latin(data):
    """Whether the high bytes stand alone between plain letters, as accents do."""
    high = re.findall(rb"[\x80-\xff]+", data)
    total = sum(map(len, high))
    in_runs = sum(len(run) for run in high if len(run) > 2)
    odd = sum(run.count(byte) for run in high for byte in _NOT_WESTERN)
    return in_runs <= total * 0.3 and odd <= total * 0.1


def _guess(data):
    system = system_codepage()
    latin = _looks_latin(data)
    fits = system is not None and (system in _LATIN or system.startswith("iso8859")) == latin
    if fits and _decodes(data, system):
        return system
    if latin and _decodes(data, "cp1252"):
        return "cp1252"
    from charset_normalizer import from_bytes  # what markitdown uses, here on the whole file

    best = from_bytes(data).best()
    return _codec(best.encoding) if best is not None else None


def read_encoding(data, ext):
    """(codec, warnings, data) for the bytes of a text file. The data changes only when no codec fits all of it."""
    if data.startswith(codecs.BOM_UTF8):
        # Beautiful Soup, which reads HTML, takes the mark off before it uses the codec.
        codec = "utf-8" if ext in (".html", ".htm") else "utf-8-sig"
        if _decodes(data, codec):
            return codec, [], data
    for mark, codec in ((codecs.BOM_UTF32_LE, "utf-32"), (codecs.BOM_UTF16_LE, "utf-16-le"), (codecs.BOM_UTF16_BE, "utf-16-be")):
        if data.startswith(mark) and _decodes(data, codec):
            return codec if ext in (".html", ".htm") else codec[:6], [], data
    nulls = data[:4096].count(0)
    if nulls > len(data[:4096]) / 4:  # UTF-16 without a mark; the zeros are the empty half of plain letters
        codec = "utf-16-be" if data[:4096:2].count(0) > nulls / 2 else "utf-16-le"
        if _decodes(data, codec):
            return codec, [], data
    if _decodes(data, "utf-8"):
        return "utf-8", [], data

    text = data.decode("utf-8", "replace")
    lost = text.count("\ufffd")
    if len(re.findall(r"[^\x00-\x7f\ufffd]", text)) > 2 * lost:
        places = "One letter is damaged in this file and stands" if lost == 1 else f"{lost:,} letters are damaged in this file and stand"
        return "utf-8", [f"{places} as \ufffd in the Markdown."], text.encode("utf-8")

    if ext in (".html", ".htm", ".xml"):
        found = re.search(rb"""(?:charset|encoding)\s*=\s*["']?\s*([\w.:-]+)""", data[:4096], re.I)
        declared = _codec(found.group(1).decode("ascii", "ignore")) if found else None
        if declared == "iso8859-1":
            declared = "cp1252"  # what browsers do: the same letters, and quotation marks and the euro sign too
        if declared and declared != "utf-8" and _decodes(data, declared):
            return declared, [], data

    codec = _guess(data)
    if codec is None:
        codec, data = "utf-8", data.decode("cp1252", "replace").encode("utf-8")
        name = _NAMES["cp1252"]
    else:
        name = _NAMES.get(codec, codec)
    return codec, [
        f"This file does not say how its letters are stored, so they were read as {name}, which is a guess. "
        "If letters look wrong, save the file as UTF-8 and convert it again."
    ], data


def _fit(rows):
    """How well a separator fits: the share of rows with the usual number of columns, 0 when it is no table."""
    rows = [row for row in rows if row]
    counts = [len(row) for row in rows]
    if not counts:
        return 0
    usual = max(set(counts), key=lambda n: (counts.count(n), n))
    if usual < 2:
        return 0
    if counts[0] != usual:
        # Lines above the table, as banks write them. Two columns are too few to tell them from a column of sentences.
        start = counts.index(usual)
        counts = counts[start:]
        if usual < 3 or start > 10 or len(counts) < 2:
            return 0
        return counts.count(usual) / len(counts) * 0.95
    return counts.count(usual) / len(counts)


def csv_with_commas(text):
    """The same table separated by commas, or None when it already is."""
    from itertools import islice

    csv.field_size_limit(2**31 - 1)
    given = re.match(r'"?sep=(.)"?\r?\n', text)  # Excel's own way to name the separator
    if given:
        text, best = text[given.end():], given.group(1)
    else:
        fits = {}
        for separator in "\t;,":
            fits[separator] = _fit(islice(csv.reader(io.StringIO(text, newline=""), delimiter=separator), 500))
        # The first of equals wins: "1,5;2,5" fits both ways, and only the semicolon is meant.
        best = max(fits, key=lambda s: fits[s])
        if best != "," and fits[best] < 0.9:
            best = ","
    rows = list(csv.reader(io.StringIO(text, newline=""), delimiter=best))
    widths = {len(row) for row in rows if row}
    if best == "," and not given and len(widths) < 2:
        return None
    # markitdown before 0.1.8 cuts every row at the width of the first one.
    out = io.StringIO(newline="")
    writer = csv.writer(out)
    for row in rows:
        writer.writerow(row + [""] * (max(widths, default=0) - len(row)) if row else row)
    return out.getvalue()
