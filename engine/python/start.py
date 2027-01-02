"""What the engine does before the first file. engine/main.mjs has set the path."""
import errno
import os

from later import load_later

load_later("pandas")


def _link(source, target):
    """os.link for two names in the folder of the result; Python for WebAssembly has none."""
    import engine_bridge

    code = engine_bridge.link(source, target)
    if code:
        raise OSError(getattr(errno, code, errno.EIO), "no hard link", target)


if not hasattr(os, "link"):
    os.link = _link

from markitdown_runner import main  # noqa: E402,F401
