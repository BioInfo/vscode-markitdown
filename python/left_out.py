"""What a conversion leaves behind, counted from the source file, as finished sentences for the person."""
import json
import re
import zipfile

# Letters in runs of 18 or more, as a share of all letters. See scripts/losses-test.py for the measured files.
GLUED_RUN = 18
GLUED_SHARE = 0.10
# Alphabets that put spaces between words; Chinese, Japanese and Thai do not.
_LETTERS = re.compile(r"[A-Za-z\u00c0-\u024f\u0370-\u03ff\u0400-\u052f]+")
_SETTING = 'The setting "markitdown.keepDataUris" keeps pictures in the Markdown.'


def count(n, one, many=None):
    return f"1 {one}" if n == 1 else f"{n:,} {many or one + 's'}"


def names(items, limit=10):
    more = len(items) - limit
    return ", ".join(items[:limit]) + (f" and {more:,} more" if more > 0 else "")


def page_ranges(pages):
    """[1, 4, 5, 6] -> "pages 1 and 4 to 6"."""
    groups = []
    for page in pages:
        if groups and page == groups[-1][1] + 1:
            groups[-1][1] = page
        else:
            groups.append([page, page])
    parts = []
    for first, last in groups:
        parts += [f"{first} to {last}"] if last > first + 1 else [str(n) for n in range(first, last + 1)]
    if len(parts) > 8:
        return f"pages {', '.join(parts[:8])} and more"
    listed = parts[0] if len(parts) == 1 else f"{', '.join(parts[:-1])} and {parts[-1]}"
    return ("page " if len(pages) == 1 else "pages ") + listed


def glued_share(text):
    runs = [len(run) for run in _LETTERS.findall(text)]
    letters = sum(runs)
    return sum(n for n in runs if n >= GLUED_RUN) / letters if letters >= 200 else 0


def pdf_text(text):
    share = glued_share(text)
    if share < GLUED_SHARE:
        return []
    return [f"Many words in this PDF came out without the spaces between them (about {share:.0%} of the letters). "
            "Compare the Markdown with the PDF before you use it."]


def pdf_pages(path):
    """Pages that show something and hold no text. Blank pages do not count."""
    import pypdfium2
    import pypdfium2.raw as raw

    without, pictures, total = [], True, 0
    pdf = pypdfium2.PdfDocument(path)
    try:
        total = len(pdf)
        for number in range(total):
            page = pdf[number]
            words = page.get_textpage()
            if not words.get_text_range().strip():
                kinds = {thing.type for thing in page.get_objects(max_depth=3)}
                if kinds:
                    without.append(number + 1)
                    pictures = pictures and raw.FPDF_PAGEOBJ_IMAGE in kinds
            words.close()
            page.close()
    finally:
        pdf.close()
    if not without:
        return []
    one = len(without) == 1
    what = ("is a scan and has" if one else "are scans and have") if pictures else ("has" if one else "have")
    if len(without) == total:
        who = "The only page" if one else f"All {total:,} pages"
        return [f"{who} {what} no text. Text in pictures is not read yet."]
    return [f"{len(without):,} of {total:,} pages {what} no text ({page_ranges(without)})."]


def _pictures(total, kept, charts=0, setting=True):
    lost = max(0, total - kept)
    parts = ([count(lost, "picture")] if lost else []) + ([count(charts, "chart")] if charts else [])
    if not parts:
        return []
    were = "was" if lost + charts == 1 else "were"
    return [f"{' and '.join(parts)} {were} left out." + (f" {_SETTING}" if lost and setting else "")]


def office(path, ext, text):
    """Pictures and charts of a Word, PowerPoint, Excel or EPUB file."""
    kept = len(re.findall(r"\]\(data:image/[^),]*,", text))
    with zipfile.ZipFile(path) as archive:
        parts = archive.namelist()

        def tally(pattern, tag):
            return sum(len(re.findall(tag, archive.read(part))) for part in parts if re.fullmatch(pattern, part))

        if ext == ".docx":
            # Word stores some pictures twice, the second time for old versions.
            body = re.sub(rb"<mc:Fallback>.*?</mc:Fallback>", b"", archive.read("word/document.xml"), flags=re.S)
            charts = sum(1 for part in parts if re.fullmatch(r"word/charts/chart\w*\.xml", part))
            return _pictures(len(re.findall(rb"<pic:pic[ >]|<v:imagedata ", body)), kept, charts)
        if ext == ".pptx":
            return _pictures(tally(r"ppt/slides/slide\d+\.xml", rb"<p:pic[ >]"), kept)
        if ext == ".xlsx":
            charts = sum(1 for part in parts if re.fullmatch(r"xl/charts/chart(Ex)?\d+\.xml", part))
            return _pictures(tally(r"xl/drawings/drawing\d+\.xml", rb"<(?:xdr:)?pic[ >]"), 0, charts, setting=False)
        if ext == ".epub":
            return _pictures(tally(r"(?i).*\.x?html?", rb"<(?:img|image|svg:image)\b"), kept, setting=False)
    return []


def html(data, keep_data_uris):
    inside = len(re.findall(rb"""<img\b[^>]*\bsrc\s*=\s*["']?data:""", data, re.I))
    return [] if keep_data_uris else _pictures(inside, 0)


def notebook(text):
    """(the notebook with the text results as cells of their own, or None; warnings). markitdown drops all results."""
    try:
        book = json.loads(text)
        cells, pictures, pages, found = [], 0, 0, False
        for cell in book["cells"]:
            cells.append(cell)
            words = []
            for result in cell.get("outputs") or []:
                data = result.get("data") or {}
                pictures += sum(1 for kind in data if kind.startswith("image/"))
                if result.get("output_type") == "stream":
                    words.append("".join(result.get("text", "")))
                elif result.get("output_type") == "error":
                    words.append(f"{result.get('ename')}: {result.get('evalue')}")
                elif any(kind.startswith("image/") for kind in data):
                    pass  # its text only says "<Figure size 640x480>"
                elif "text/plain" in data:
                    words.append("".join(data["text/plain"]))
                elif "text/html" in data:
                    pages += 1
            printed = "\n".join(word.rstrip("\n") for word in words)
            printed = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", printed)  # colors of a terminal
            printed = "\n".join(line.rstrip("\r").rpartition("\r")[2] for line in printed.split("\n"))  # a progress bar: only its last state
            if printed.strip():
                fence = "`" * max(3, 1 + max(map(len, re.findall("`+", printed)), default=0))
                cells.append({"cell_type": "markdown", "source": [f"{fence}\n{printed}\n{fence}"]})
                found = True
        book["cells"] = cells
    except (ValueError, KeyError, TypeError, AttributeError):
        return None, []
    parts = ([count(pictures, "picture")] if pictures else []) + ([count(pages, "web page")] if pages else [])
    were = "was" if pictures + pages == 1 else "were"
    warnings = [f"{' and '.join(parts)} in the results {were} left out."] if parts else []
    return json.dumps(book) if found else None, warnings


def mail(path, text):
    import olefile

    attached = []
    with olefile.OleFileIO(path) as message:
        for folder in sorted({entry[0] for entry in message.listdir() if entry[0].startswith("__attach_version")}):
            name = "(no name)"
            for prop, codec in (("3707001F", "utf-16-le"), ("3707001E", "cp1252"), ("3001001F", "utf-16-le"), ("3704001F", "utf-16-le"), ("3704001E", "cp1252")):
                stream = [folder, f"__substg1.0_{prop}"]
                if message.exists(stream):
                    name = message.openstream(stream).read().decode(codec, "replace").strip("\0") or name
                    break
            attached.append(name)
    warnings = []
    if not text.partition("## Content")[2].strip():
        warnings.append("The text of this message is stored in a form that is not read. Only sender, recipient and subject are in the Markdown.")
    if attached:
        warnings.append(f"{count(len(attached), 'attachment')} {'was' if len(attached) == 1 else 'were'} left out: {names(attached)}.")
    return warnings
