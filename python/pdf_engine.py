"""Reads the text of a PDF with LiteParse. No OCR, no models, no network.

    convert(path, *, headers=True) -> (markdown, warnings)

headers=False leaves out what repeats at the edges of the pages. LiteParse also takes lines for that
which differ only in their numbers: the rows of a table, or all of a certificate printed for each person.

EngineUnavailable: LiteParse is missing or is another version. Use markitdown.
EngineFailed: this file could not be read. `kind` says why, `use_markitdown` whether markitdown may try.
"""
import mmap
import os
import re
import zlib

VERSION = "2.26.0"

# A PDF is refused when it unpacks to more than both. Real ones reach 7 times their size.
_UNPACKED_BYTES = 300_000_000
_UNPACKED_TIMES = 50

# LiteParse stops after 1,000 pages without a word, unless it is told how many to read. It also keeps every page
# in memory, 2 GB for about 2,200 full ones. So a longer PDF is read in parts, and only the text is kept. Small
# parts take less memory, but LiteParse sets the level of a heading by the pages it reads together.
_PAGES_AT_ONCE = 1000
_PAGES_IN_A_PART = 500


class EngineUnavailable(Exception):
    pass


class EngineFailed(Exception):
    def __init__(self, reason, kind="error", use_markitdown=True):
        super().__init__(reason)
        self.reason = reason
        self.kind = kind
        self.use_markitdown = use_markitdown


def load():
    # These variables can switch on a table model with a licence of its own.
    for name in [n for n in os.environ if n.upper().startswith("LITEPARSE_")]:
        del os.environ[name]
    try:
        from importlib.metadata import PackageNotFoundError, version

        found = version("liteparse")
        from liteparse import LiteParse
    except PackageNotFoundError as exc:
        raise EngineUnavailable("LiteParse is not installed.") from exc
    except Exception as exc:
        raise EngineUnavailable(f"LiteParse can't be loaded: {exc}") from exc
    if found != VERSION:
        raise EngineUnavailable(f"LiteParse {found} is installed, {VERSION} is needed.")
    return LiteParse


def convert(path, *, headers=True):
    LiteParse = load()
    refuse_greedy(path)
    texts, seen = [], _Seen()
    total = _parse(LiteParse, path, headers, 1, 1).total_pages
    size = total if total <= _PAGES_AT_ONCE else _PAGES_IN_A_PART
    nothing = 0
    for first in range(1, total + 1, size or 1):
        result = _parse(LiteParse, path, headers, first, size)
        if not headers and any(_letters(page.text) and not _letters(page.markdown) for page in result.pages):
            whole = {page.page_num: page for page in _parse(LiteParse, path, True, first, size).pages}
            result.pages = [page if _letters(page.markdown) else whole.get(page.page_num, page) for page in result.pages]
        texts += _texts(result.pages, headers, seen)
        # A damaged PDF can claim a million pages. Two parts without one are its end, a single one can be a bad stretch.
        nothing = 0 if result.pages else nothing + 1
        if nothing == 2:
            break
    return "\n\n".join(texts) + ("\n" if texts else ""), _warnings(seen, total)


class _Seen:
    """What the warnings need to know of the pages that were read."""

    def __init__(self):
        self.read, self.scans, self.garbled, self.melted = set(), [], [], []
        self.pictures = {}  # place on the page: numbers of the pages with a picture there


def _parse(LiteParse, path, headers, first, count):
    part = {"target_pages": f"{first}-{first + count - 1}"} if first > 1 else {}
    try:
        return LiteParse(
            output_format="markdown",
            quiet=True,
            ocr_enabled=False,
            ocr_backend="tesseract",
            image_mode="placeholder",
            extract_links=True,
            extract_blocks=True,
            include_complexity=True,
            continue_on_page_error=True,
            normalize_punctuation=False,
            keep_headers_footers=headers,
            max_pages=count,
            **part,
        ).parse(path)
    except BaseException as exc:
        # A fault in LiteParse's Rust code arrives as a PanicException, which is no Exception.
        if not isinstance(exc, Exception) and type(exc).__name__ != "PanicException":
            raise
        if isinstance(exc, MemoryError):
            raise
        text = str(exc)
        if "password" in text.lower():
            raise EngineFailed("This PDF is locked with a password. Save a copy without the password and convert that.",
                               "password", False) from exc
        if "invalid pdf" in text.lower():
            raise EngineFailed("This PDF is damaged and can't be read.", "damaged") from exc
        raise EngineFailed(f"LiteParse could not read this PDF: {text}") from exc


def _texts(pages, headers, seen):
    sideways = _sideways(pages, headers)
    texts = []
    for page in pages:
        text = _UNDERLINE.sub("", _PICTURE.sub("", page.markdown))
        text, unsure = _split_melted_rows(text, page)
        if unsure:
            seen.melted.append(page.page_num)
        if any("$" in item.text for item in page.text_items):
            text = _escape_prices(text)
        text = "\n\n".join([text, "  \n".join(sideways[page.page_num])])
        text = re.sub(r"\n{3,}", "\n\n", text).strip()
        if text:
            texts.append(text)
        seen.read.add(page.page_num)
        if not page.text.strip() and _shows_something(page):
            seen.scans.append(page.page_num)
        if _unreadable(page.markdown):
            seen.garbled.append(page.page_num)
        for b in page.blocks or []:
            if b.kind == "figure" and b.bbox:
                place = tuple(round(v) for v in (b.bbox.x, b.bbox.y, b.bbox.width, b.bbox.height))
                seen.pictures.setdefault(place, set()).add(page.page_num)
    return texts


# Placeholders for pictures that are not saved, so the links would lead nowhere.
_PICTURE = re.compile(r"^!\[\]\(img_p\d+_\d+\.\w+\)[ \t]*$", re.M)
# A table's line that touches a text counts as underlining, even in the middle of a number: <u>2</u>242.
_UNDERLINE = re.compile(r"</?u>")


def _sideways(pages, headers):
    """Text turned by 90 degrees, such as headings of narrow columns: LiteParse reads it and leaves it out."""
    found, on = {}, {}
    for page in pages:
        used = {i for b in page.blocks or [] for i in b.text_item_indices}
        found[page.page_num] = [it.text.strip() for i, it in enumerate(page.text_items)
                                if i not in used and round(it.rotation) % 180 == 90 and it.text.strip()]
        for text in set(found[page.page_num]):
            on[text] = on.get(text, 0) + 1
    # A notice in the margin of many pages is a page header.
    return {n: [t for t in texts if headers or on[t] < 4] for n, texts in found.items()}


def _warnings(seen, total):
    scans, garbled, melted = seen.scans, seen.garbled, seen.melted
    failed = [n for n in range(1, total + 1) if n not in seen.read]
    # A logo at the same place on most pages counts once.
    pictures = sum(1 if len(on) > 3 and len(on) > len(seen.read) / 2 else len(on) for on in seen.pictures.values())
    out = []
    if scans and len(scans) == total:
        out.append(("This PDF is a scan and has no text." if total == 1 else f"All {total} pages are scans and have no text.")
                   + " Text in pictures is not read yet.")
    elif scans:
        verb = "is a scan and has" if len(scans) == 1 else "are scans and have"
        out.append(f"{len(scans)} of {total} pages {verb} no text ({_pages(scans)}).")
    if failed:
        out.append(f"{len(failed)} of {total} pages could not be read ({_pages(failed)}).")
    if garbled:
        out.append(f"The PDF does not say which letters it shows on some pages, so their text may be wrong ({_pages(garbled)}).")
    if melted:
        out.append(f"Some table rows may have run together ({_pages(melted)}). Compare them with the PDF.")
    if pictures:
        out.append("1 picture was left out." if pictures == 1 else f"{pictures} pictures were left out.")
    return out


def _unreadable(text):
    """Some fonts don't say which letter a sign is. LiteParse's own is_garbled was wrong on 11 of 12 pages."""
    odd = sum(ch == "\ufffd" or "\ue000" <= ch <= "\uf8ff" or ch < " " and ch not in "\t\n\r" for ch in text)
    return odd > 0.01 * len(text)


def _shows_something(page):
    c = page.complexity
    return c.full_page_image or c.image_block_count > 0 or bool(c.uncovered_vector_area)


def _pages(numbers):
    runs = []
    for n in sorted(numbers):
        if runs and n == runs[-1][1] + 1:
            runs[-1][1] = n
        else:
            runs.append([n, n])
    parts = [p for a, b in runs for p in ([f"{a} to {b}"] if b > a + 1 else [str(n) for n in range(a, b + 1)])]
    if len(parts) > 6:
        parts = parts[:5] + [f"{len(parts) - 5} more places"]
    text = parts[0] if len(parts) == 1 else ", ".join(parts[:-1]) + " and " + parts[-1]
    return ("page " if len(numbers) == 1 else "pages ") + text


def refuse_greedy(path):
    """Unpack what LiteParse would unpack, keep nothing, and stop at the limit."""
    size = os.path.getsize(path)
    if not size:
        raise EngineFailed("This PDF is empty.", "damaged", False)
    limit = max(_UNPACKED_BYTES, _UNPACKED_TIMES * size)
    total = 0
    with open(path, "rb") as fh, mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ) as data:
        end = 0
        for m in re.finditer(rb"(?<!end)stream\r?\n", data):
            if m.start() < end:
                continue
            head = data[max(0, m.start() - 1500):m.start()]
            head = head[head.rfind(b"obj"):]
            # Pictures are never unpacked here, and a big scan may honestly be big.
            if re.search(rb"/Subtype\s*/Image", head):
                continue
            layers = len(re.findall(rb"/(?:FlateDecode|Fl)\b", head))
            if not layers:
                continue
            total, end = _unpack(data, m.end(), layers, total, limit)
            if total > limit:
                raise EngineFailed(
                    f"This PDF is {_mb(size)} MB and unpacks to more than {_mb(limit)} MB. "
                    "It was not converted, because it could use up the memory of this computer.", "greedy", False)


def _mb(size):
    return max(1, round(size / 1_000_000))


def _unpack(data, pos, layers, total, limit):
    """Bytes unpacked so far, with every layer of compression counted, and where the packed bytes end."""
    chain = [zlib.decompressobj() for _ in range(layers)]

    def feed(level, chunk):
        nonlocal total
        z = chain[level]
        while chunk and not z.eof and total <= limit:
            out = z.decompress(chunk, 1 << 20)
            chunk = z.unconsumed_tail
            total += len(out)
            if out and level + 1 < layers:
                feed(level + 1, out)

    try:
        while pos < len(data) and not chain[0].eof and total <= limit:
            chunk = data[pos:pos + 65536]
            pos += len(chunk)
            feed(0, chunk)
        pos -= len(chain[0].unused_data)
    except zlib.error:
        pass  # encrypted or damaged: LiteParse decides
    return total, pos


def _escape_prices(text):
    """VS Code reads "$...$" as a formula. LiteParse writes real ones that way; two prices look the same."""
    out, pos = [], 0
    for m in re.finditer(r"(?<!\\)\$(?=\S)([^$\n]*?)(?<=[^\s\\])\$(?!\d)", text):
        if m.start() < pos or _is_formula(m[1]):
            continue
        out += [text[pos:m.start()], "\\$", m[1], "\\$"]
        pos = m.end()
    return "".join(out) + text[pos:]


def _is_formula(s):
    return bool(re.search(r"[\\^_{}]", s)) or not re.search(r"[A-Za-z]{2}|\d\s|\s\d", s) and not s[:1].isdigit()


# LiteParse makes one row of everything between two drawn lines, and mixes the numbers of its columns.
# Each cell names the text boxes it was read from, so the rows can be told apart by height again.

def _split_melted_rows(text, page):
    items, lines = page.text_items, text.split("\n")
    at, unsure = 0, False
    for block in page.blocks or []:
        if block.kind == "merged_table":  # written as HTML, left as it is
            unsure = unsure or any(_numbers_melted(c, items) for row in block.rows for c in row)
        if block.kind != "table" or not block.rows:
            continue
        rows = ([block.header] if block.header else []) + block.rows
        found = _find(lines, at, rows)
        if found is None:
            continue
        if len(rows) == 2 and _is_running_text(rows[1], items):
            lines[found:found + 3] = [_heading_or_line(rows[0], rows[1], items), "", " ".join(c.text.strip() for c in rows[1] if c.text.strip())]
            at = found + 3
            continue
        split = [_split_row(row, items) for row in rows]
        if any(split):
            new = _table([s or [[_one_line(cell, text, items) for cell, text in zip(row, _cells(lines[found + i + (i > 0)]))]]
                          for i, (row, s) in enumerate(zip(rows, split))])
            lines[found:found + len(rows) + 1] = new
            at = found + len(new)
        else:
            at = found + len(rows) + 1
        unsure = unsure or any(not s and any(_numbers_melted(c, items) for c in row) for s, row in zip(split, rows))
    return "\n".join(lines), unsure


def _is_running_text(row, items):
    """One line of words with nothing but a space between the cells: a sentence, not columns."""
    cells = [[items[i] for i in c.text_item_indices] for c in row if c.text.strip()]
    if len(cells) < 2 or any(_is_value(c.text.strip()) for c in row if c.text.strip()):
        return False
    boxes = [it for cell in cells for it in cell]
    if not all(cells) or len(_text_lines(boxes)) > 1:
        return False
    return all(min(it.x for it in b) - max(it.x + it.width for it in a) < 0.6 * max(it.height for it in boxes)
               for a, b in zip(cells, cells[1:]))


def _heading_or_line(row, below, items):
    fonts = [{items[i].font_name for c in r for i in c.text_item_indices} for r in (row, below)]
    text = " ".join(c.text.strip() for c in row if c.text.strip())
    return text if fonts[0] & fonts[1] else f"**{text}**"


def _cells(line):
    return [c.strip() for c in re.split(r"(?<!\\)\|", line.strip()[1:-1])]


def _find(lines, at, rows):
    """Where the table stands in the page's Markdown: its first line, the |---| line, the others."""
    want = [[_letters(_UNDERLINE.sub("", c.text)) for c in row] for row in rows]
    for i in range(at, len(lines) - len(rows)):
        if lines[i].startswith("|") and re.fullmatch(r"\|(?:\s*:?-+:?\s*\|)+", lines[i + 1].strip()):
            here = [lines[i]] + lines[i + 2:i + 1 + len(rows)]
            if all(line.startswith("|") and [_letters(c) for c in _cells(line)] == w for line, w in zip(here, want)):
                return i
    return None


_COMMAND = re.compile(r"\\[A-Za-z]+")


def _letters(s):
    """Letters and digits without markup, to match the Markdown with the text boxes."""
    return "".join(ch for ch in re.sub(r"\]\([^)\s]*\)", "", _COMMAND.sub("", s)) if ch.isascii() and ch.isalnum())


def _text_lines(items):
    """Boxes grouped by height; a raised or lowered small one belongs to the line it touches most."""
    groups = []
    for it in sorted(items, key=lambda it: -it.height):
        def shared(g):
            return min(it.y + it.height, g[1]) - max(it.y, g[0])
        best = max(groups, key=shared, default=None)
        if best and shared(best) > 0.4 * it.height:
            best[2].append(it)
        else:
            groups.append((it.y, it.y + it.height, [it]))
    return sorted(groups, key=lambda g: g[0])


# A formula is one word, spaces included. A "$" alone is a word too.
_WORD = re.compile(r"(?:\$[^$\s]+\$|\$(?=\S)[^$]*[\\^_{}][^$]*(?<=\S)\$|\S)+")


def _words(cell, items):
    """The cell's lines and its words as (line, x, word), or None if the words can't be matched with the boxes."""
    boxes = [items[i] for i in cell.text_item_indices]
    groups = _text_lines(boxes)
    line_of = {id(it): n for n, g in enumerate(groups) for it in g[2]}
    chars = [(ch, line_of[id(it)], it.x + it.width * n / len(it.text))
             for it in boxes for n, ch in enumerate(_COMMAND.sub(lambda m: " " * len(m[0]), it.text)) if not ch.isspace()]
    out, at = [], 0
    text = _UNDERLINE.sub("", cell.text)
    words = _WORD.findall(text)
    if "".join("".join(words).split()) != "".join(text.split()):
        return None
    for word in words:
        # A word without a plain letter or digit ("&", "-", "Банк") is matched by its first character.
        key = _letters(word) or (word.lstrip("\\") or word)[:1]
        where = []
        for want in key:
            while at < len(chars) and chars[at][0] != want:
                if _letters(chars[at][0]):
                    return None
                at += 1
            if at == len(chars):
                return None
            where.append(chars[at])
            at += 1
        if len({line for _, line, _ in where}) > 1:
            return None
        out.append((where[0][1], where[0][2], word))
    return None if any(_letters(ch) for ch, _, _ in chars[at:]) else (groups, out)


def _split_row(row, items):
    """The rows melted into this one, or None. Each is a list of cells, each cell a list of (x, word).

    Only when the lines of all cells stand at the same heights and one column holds nothing but numbers:
    text that merely wraps looks different.
    """
    parsed = {}
    for n, cell in enumerate(row):
        if cell.text.strip():
            parsed[n] = _words(cell, items)
            if parsed[n] is None:
                return None
    if len(parsed) < 2:
        return None
    heights = max((groups for groups, _ in parsed.values()), key=len)
    if len(heights) < 2:
        return None
    out = [[[] for _ in row] for _ in heights]
    for n, (groups, words) in parsed.items():
        place = []
        for top, bottom, _ in groups:
            near = min(range(len(heights)), key=lambda i: abs(sum(heights[i][:2]) - top - bottom))
            if abs(sum(heights[near][:2]) - top - bottom) / 2 > 0.4 * (bottom - top):
                if len(groups) > 1:
                    return None
                near = 0  # one label in the middle of its rows
            place.append(near)
        if len(set(place)) < len(place):
            return None
        for line, x, word in words:
            out[place[line]][n].append((x, word))
        for r in out:
            r[n].sort(key=lambda w: w[0])
    if not any(_is_number_column([r[n] for r in out if r[n]]) for n in parsed):
        return None
    return out


def _one_line(cell, text, items):
    """A cell of a row that stays as it is: its words if it is one line of numbers, else its text in one piece."""
    parsed = _words(cell, items) if text else None
    if parsed and len(parsed[0]) == 1 and all(_is_value(w) for _, _, w in parsed[1]):
        return sorted((x, w) for _, x, w in parsed[1])
    return [(0, text)] if text else []


def _is_number_column(cells):
    words = [w for c in cells for _, w in c]
    return (len(cells) > 1 and all(_is_value(w) or len(w) < 3 for w in words)
            and 2 * sum(_is_value(c[0][1]) for c in cells) >= len(cells))


def _is_value(word):
    return bool(re.match(r"[$*(<>≤≥~±+\-−–€£]*[.,]?\d|[-−–—]$", word))


def _numbers_melted(cell, items):
    boxes = [items[i] for i in cell.text_item_indices]
    groups = _text_lines(boxes)
    return len(groups) > 2 and all(_is_value(it.text.strip()) for it in boxes if it.text.strip())


def _table(split):
    rows = [r for part in split for r in part]
    columns = []
    for n in range(max(map(len, rows))):
        cells = [r[n] if n < len(r) else [] for r in rows]
        count = {len(c) for part in split if len(part) > 1 for c in [r[n] if n < len(r) else [] for r in part] if c}
        k = count.pop() if len(count) == 1 else 1
        columns += _split_column(cells, k) or [[" ".join(w for _, w in c) for c in cells]]
    out = ["| " + " | ".join(col[i] for col in columns) + " |" for i in range(len(rows))]
    return out[:1] + ["|" + "---|" * len(columns)] + out[1:]


def _split_column(cells, k):
    """k columns of numbers that were read as one, when each row has k numbers and they stand above each other.

    A heading above them stays in one piece over the first: which word belongs to which column is not certain.
    """
    fits = [len(c) == k and all(_is_value(w) for _, w in c) for c in cells]
    if k < 2 or not any(fits):
        return None
    first = fits.index(True)
    if any(c and not ok for c, ok in zip(cells[first:], fits[first:])):
        return None
    filled = [c for c, ok in zip(cells, fits) if ok]
    if any(max(c[j][0] for c in filled) >= min(c[j + 1][0] for c in filled) for j in range(k - 1)):
        return None
    return [[c[j][1] if ok else " ".join(w for _, w in c) if j == 0 else "" for c, ok in zip(cells, fits)]
            for j in range(k)]
