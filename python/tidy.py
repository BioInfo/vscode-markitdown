r"""A bar in a cell stays in its cell (MD-28).

Every table markitdown writes from Word, PowerPoint, a web page or Excel passes through one
class, its `_CustomMarkdownify`, and through `convert_td` and `convert_th`. This wraps both:
the text of each cell gets the escape before the class builds the row, so each `|` in the
cell becomes `\|` and the backslashes right before it are doubled, or GitHub drops one. The
delimiter the class adds between cells is not the cell's, and stays. Outside a table a bar is
an ordinary character and stays.

A picture that is left out must not leave a link that leads nowhere (MD-26). Word and web
pages go through `_CustomMarkdownify.convert_img`; PowerPoint through
`PptxConverter._convert_picture_to_markdown`. Both are wrapped here: when the picture is
left out, the description stands in place of the link, `[Picture: A red field]`, or
`[Picture]` when it has none. With `markitdown.keepDataUris` on, kept pictures stay as they
are, and a web page's links to files beside it or online stay too, since they can be right.
While an EPUB is read, every picture link that isn't `http`, `https` or `data` is dead, for
the files are inside the book; `markitdown_runner._run_markitdown` says when that is so.
"""
import re

# A bar, with the backslashes right before it.
_BARS = re.compile(r"(\\*)\|")


def escape(text):
    """Escape each bar, doubling the backslashes right before it."""
    return _BARS.sub(r"\1\1\\|", text)


def install(markdownify_module):
    """Give markitdown's class of table cells the escape, once."""
    target = markdownify_module._CustomMarkdownify
    if getattr(target, "_cell_bars", False):
        return
    for name in ("convert_td", "convert_th"):
        original = getattr(target, name)

        def one_cell(self, el, text, *args, _original=original, **kwargs):
            return _original(self, el, escape(text), *args, **kwargs)

        setattr(target, name, one_cell)
    target._cell_bars = True


# A picture link: the lines around it, its description and its address. A description can hold brackets.
_LINK = re.compile(r"^(\s*)!\[(.*?)\]\((.*)\)(\s*)$", re.S)

# Whether the pictures being read are inside a book (an EPUB), where a link that is not to
# the web leads nowhere. Set by markitdown_runner._run_markitdown before each conversion.
_book = False


def in_book(yes):
    """Say whether the pictures now being read are inside a book (an EPUB)."""
    global _book
    _book = bool(yes)


def _is_dead(src, keep):
    """A data: address is cut short unless pictures are kept. Inside a book only the web can be reached."""
    low = src.lower()
    if low.startswith("data:"):
        return not keep
    return _book and not low.startswith(("http://", "https://"))


def _description(alt):
    """`[Picture: A red field]`, or `[Picture]` without a description. Line breaks become spaces."""
    words = " ".join(alt.split())
    return f"[Picture: {words}]" if words else "[Picture]"


def install_picture_links(markdownify_module):
    """Word, web pages and EPUBs: the description in place of a dead link."""
    target = markdownify_module._CustomMarkdownify
    if getattr(target, "_picture_links", False):
        return
    original = target.convert_img

    def one_picture(self, el, text, *args, **kwargs):
        result = original(self, el, text, *args, **kwargs)
        link = _LINK.match(result)
        if link is None or not _is_dead(link[3], self.options.get("keep_data_uris", False)):
            return result
        return link[1] + _description(link[2]) + link[4]

    target.convert_img = one_picture
    target._picture_links = True


def install_pptx_pictures(pptx_module):
    """PowerPoint: markitdown makes up a file name from the shape's name, so every such link is dead.
    A description that is only the shape's name ("Picture 4") says nothing."""
    target = pptx_module.PptxConverter
    if getattr(target, "_picture_links", False):
        return
    original = target._convert_picture_to_markdown

    def one_picture(self, shape, **kwargs):
        result = original(self, shape, **kwargs)
        link = None if kwargs.get("keep_data_uris", False) else _LINK.match(result)
        if link is None:
            return result
        return link[1] + _description("" if link[2] == shape.name else link[2]) + link[4]

    target._convert_picture_to_markdown = one_picture
    target._picture_links = True
