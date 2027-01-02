"""Stands in for magika, which needs a library that does not exist in WebAssembly.

It knows no file, so markitdown goes by the name. Our runner looks into the files that matter itself.
"""


class _Unknown:
    status = "unknown"


class Magika:
    def identify_stream(self, stream):
        return _Unknown()
