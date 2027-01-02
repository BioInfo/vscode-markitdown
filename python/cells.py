"""The cells of a workbook as text, for the Excel converters of markitdown.

The escape of a bar in a cell is not here: Excel tables pass through the same class as
Word, PowerPoint and web pages, and tidy.py puts it on that class for all of them.
"""
import datetime
import math


def cell_text(value):
    if value is None or value == "":
        return ""
    if isinstance(value, float):
        if math.isnan(value):
            return "#ERROR"  # a formula that failed; which error it was is not passed on
        return format(value, ".15g")  # Excel's own precision, without the noise behind it
    if isinstance(value, datetime.datetime) and value.time() == datetime.time():
        value = value.date()
    return "<br>".join(str(value).splitlines())


def install(converter):
    """Give markitdown's module of Excel converters a pandas that reads cells as they are."""
    import pandas

    class Pandas:
        def __getattr__(self, name):
            return getattr(pandas, name)

        def read_excel(self, *args, **choices):
            choices.update(header=None, dtype=object, keep_default_na=False, na_values=[])
            return {name: _table(sheet) for name, sheet in pandas.read_excel(*args, **choices).items()}

    def _table(sheet):
        rows = [[cell_text(v) for v in row] for row in sheet.itertuples(index=False, name=None)]
        return pandas.DataFrame(rows[1:], columns=rows[0], dtype=object) if rows else sheet

    converter.pd = Pandas()
