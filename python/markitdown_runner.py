#!/usr/bin/env python3
"""MarkItDown runner — single source of truth for the VS Code extension and the
CLI functional test harness.

Two subcommands:

    check
        Verify that the `markitdown` package is importable, that it is a
        modern (>= MIN_VERSION) release, and that the MarkItDown class can be
        instantiated. Prints the detected version to stdout. Exits 0 on
        success, non-zero with a diagnostic on stderr otherwise.

    convert <input_path> <output_path>
        Convert <input_path> to Markdown and write it to <output_path> (UTF-8).
        Paths are passed as argv (the extension spawns Python without a shell,
        so there is no injection surface). Prints two lines to stdout:

            CHARS:<n>
            RESULT:{"v": 2, "ok": true, "chars": <n>, "warnings": ["...", ...]}

        <n> is the number of characters written. With 0 no file is written, and
        a warning says why. Warnings are finished English sentences about what
        is missing or was guessed. On failure `ok` is false, with `error_type`
        and `error`, a sentence for the person. Exits 0 on success, 1 with
        `Error: ...` on stderr on failure.
"""
import os
import sys


# Floor below which markitdown's converters are too old to trust. 0.0.x has
# weak DOCX handling and no `importlib.metadata`-visible version in some builds;
# pip can silently backtrack to 0.0.2 on bleeding-edge Python when `[all]` is
# requested, which is the root cause of the early "half my docx files fail"
# reports.
MIN_VERSION = (0, 1, 6)


def _installed_version():
    """Return the installed markitdown version as a tuple, or None if unknown."""
    try:
        import importlib.metadata as md
        raw = md.version("markitdown")
    except Exception:
        return None, None
    parts = []
    for chunk in raw.split(".")[:3]:
        num = ""
        for ch in chunk:
            if ch.isdigit():
                num += ch
            else:
                break
        parts.append(int(num) if num else 0)
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts), raw


def cmd_check():
    version, raw = _installed_version()
    try:
        from markitdown import MarkItDown  # noqa: F401
    except Exception as exc:  # markitdown not installed / broken
        print(f"markitdown import failed: {exc}", file=sys.stderr)
        return 1

    if version is None:
        # Importable but version unreadable — treat as too old to trust.
        print("markitdown version could not be determined", file=sys.stderr)
        return 2

    if version < MIN_VERSION:
        want = ".".join(str(n) for n in MIN_VERSION)
        print(
            f"markitdown {raw} is older than required {want}",
            file=sys.stderr,
        )
        return 3

    # Smoke-test instantiation so a half-broken install fails here, not mid-convert.
    try:
        MarkItDown()
    except Exception as exc:
        print(f"MarkItDown() instantiation failed: {exc}", file=sys.stderr)
        return 4

    print(f"{raw}, {_pdf_reader()}")
    return 0


def _pdf_reader():
    # Without it PDFs are read by markitdown, so an environment that lacks it still works.
    engine = _sibling("pdf_engine")
    try:
        engine.load()
        return f"LiteParse {engine.VERSION}"
    except engine.EngineUnavailable as exc:
        return f"PDFs without LiteParse ({exc})"


# Formats read by one converter of markitdown each. When it fails nothing else may
# try: the plain-text converter would "succeed" with the raw bytes of a damaged file.
_CONVERTERS = {
    ".pdf": "PdfConverter", ".docx": "DocxConverter", ".pptx": "PptxConverter", ".xlsx": "XlsxConverter",
    ".xls": "XlsConverter", ".epub": "EpubConverter", ".msg": "OutlookMsgConverter",
    ".png": "ImageConverter", ".jpg": "ImageConverter", ".jpeg": "ImageConverter", ".gif": "ImageConverter",
    ".wav": "AudioConverter", ".mp3": "AudioConverter", ".m4a": "AudioConverter", ".mp4": "AudioConverter",
}
_ZIP_FORMATS = {".docx", ".pptx", ".xlsx", ".epub", ".zip"}
_OLE_FORMATS = {".xls", ".msg"}
# The folder inside the file that says which of them it is, and what to call it.
_OFFICE = {".docx": ("word/", "a Word file (.docx)"), ".pptx": ("ppt/", "a PowerPoint file (.pptx)"), ".xlsx": ("xl/", "an Excel file (.xlsx)")}
_OLE_MAGIC = bytes.fromhex("D0CF11E0A1B11AE1")
_PICTURES = {".png", ".jpg", ".jpeg", ".gif"}
_MAY_HOLD_SOUND = (".mp3", ".wav", ".m4a", ".mp4", ".zip")
_SOUNDS = {".mp3", ".wav", ".m4a", ".mp4"}
# Types whose letters may be stored in different ways. The last row comes only out of ZIP files.
_TEXT = {".csv", ".json", ".xml", ".html", ".htm", ".ipynb",
         ".txt", ".md", ".markdown", ".jsonl", ".log", ".yaml", ".yml"}

_MB = 1024 * 1024
MAX_MEMBER_BYTES = 512 * _MB
MAX_TOTAL_BYTES = 2048 * _MB
MAX_ZIP_FILES = 100_000
MAX_ZIP_DEPTH = 5
MAX_PDF_BYTES = 1024 * _MB
MAX_PDF_CHARS = 20_000_000
MAX_PDF_PAGE_CHARS = 500_000


class Refused(Exception):
    """A failure with a finished sentence for the person."""

    def __init__(self, error_type, message):
        super().__init__(message)
        self.error_type = error_type


class Options:
    def __init__(self, keep_data_uris=False, transcribe=False, pdf_markitdown=False, pdf_drop_headers=False):
        self.keep_data_uris = keep_data_uris
        self.transcribe = transcribe
        self.pdf_markitdown = pdf_markitdown
        self.pdf_drop_headers = pdf_drop_headers
        self.zip_depth = 0
        self.zip_bytes = 0


def _sibling(name):
    """Load a file from this folder. Python runs with -I, which keeps the folder off the import path."""
    import importlib.util

    if name not in sys.modules:
        sys.dont_write_bytecode = True  # the extension's folder is not ours to write in
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), f"{name}.py")
        spec = importlib.util.spec_from_file_location(name, path)
        sys.modules[name] = module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return sys.modules[name]


def _identify(path, ext):
    """(type to convert it as, warnings). Raises Refused when the file is not what its name says."""
    import zipfile

    with open(path, "rb") as fh:
        head = fh.read(4096)
    if ext in _OFFICE:
        real = _real_office(path)
        if real not in (None, ext):
            return real, [f"This {ext} file is really {_OFFICE[real][1]} and was converted as one."]
    if ext in _ZIP_FORMATS and not zipfile.is_zipfile(path):
        if ext in (".docx", ".pptx", ".xlsx") and head.startswith(_OLE_MAGIC):
            if _is_encrypted_office(path):
                raise Refused("password", f"This {ext} file is protected with a password. Save a copy without the password and convert that.")
            raise Refused("corrupt", f"This file is named {ext} but is in the old Office format. Open it in Office, save it as {ext} and convert that.")
        kind = "(it is not a valid ZIP file)" if ext == ".zip" else "(it is not a valid Office/zip container)"
        raise Refused("corrupt", f"This {ext} file is damaged or not really a {ext} {kind}.")
    if ext == ".pdf" and b"%PDF" not in head[:1024]:
        raise Refused("corrupt", "This .pdf file is damaged or not really a PDF (no PDF header).")
    if ext in _OLE_FORMATS and not head.startswith(_OLE_MAGIC):
        real = _real_xls(path, head) if ext == ".xls" else None
        if real is None:
            raise Refused("corrupt", f"This {ext} file is damaged or not really a {ext}.")
        name = {".xlsx": "a newer Excel file (.xlsx)", ".html": "a web page", ".xml": "an XML file", ".csv": "a text table"}[real]
        return real, [f"This .xls file is really {name} and was converted as one."]
    return ext, []


def _real_office(path):
    """The type of a Word, PowerPoint or Excel file by what is in it; None when it is none of them."""
    import zipfile

    if not zipfile.is_zipfile(path):
        return None
    try:
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
    except (zipfile.BadZipFile, OSError, ValueError, NotImplementedError):
        return None  # damaged: the converter says so in its own place
    found = [ext for ext, (folder, _) in _OFFICE.items() if any(name.startswith(folder) for name in names)]
    return found[0] if len(found) == 1 else None


def _type_of(path, ext):
    """The type of a file out of a ZIP when its name does not tell: none, or one we don't know. `ext` when nothing is found."""
    import mimetypes

    if ext in _CONVERTERS or ext in _TEXT or ext in (".zip", ".rss", ".atom"):
        return ext
    # Without what this computer has added, so that it is the same everywhere.
    kind = mimetypes.MimeTypes().guess_type("name" + ext)[0] or ""
    if kind.startswith("text/") or kind.endswith(("xml", "json")):
        return ext  # markitdown goes by the name
    with open(path, "rb") as fh:
        head = fh.read(4096)
    if head.startswith(b"%PDF"):
        return ".pdf"
    if head.startswith(_OLE_MAGIC):
        try:
            import olefile

            with olefile.OleFileIO(path) as ole:
                return ".msg" if ole.exists("__properties_version1.0") else ".xls" if ole.exists("Workbook") or ole.exists("Book") else ext
        except Exception:
            return ext
    real = _real_office(path)
    if real or not head.strip():
        return real or ext
    if head.startswith((b"\xff\xfe", b"\xfe\xff")):
        head = head[: len(head) // 2 * 2].decode("utf-16", "replace").encode("utf-8")
    if any(byte < 32 and byte not in b"\t\r\n\f\x1b" for byte in head):
        return ext
    return ".html" if head.lower().lstrip(b"\xef\xbb\xbf \r\n\t").startswith((b"<!doctype html", b"<html")) else ".txt"


def _is_encrypted_office(path):
    try:
        import olefile

        with olefile.OleFileIO(path) as ole:
            return ole.exists("EncryptedPackage")
    except Exception:
        return False


def _real_xls(path, head):
    """Many programs export a web page or a text table and name it .xls; Excel opens those."""
    import zipfile

    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as archive:
            return ".xlsx" if "xl/workbook.xml" in archive.namelist() else None
    if head.startswith((b"\xff\xfe", b"\xfe\xff")):
        head = head[: len(head) // 2 * 2].decode("utf-16", "replace").encode("utf-8")
    if not head.strip() or any(byte < 32 and byte not in b"\t\r\n\f" for byte in head):
        return None
    start = head.lower()
    if b"<html" in start or b"<table" in start or b"<!doctype html" in start:
        return ".html"
    if start.lstrip(b"\xef\xbb\xbf \r\n\t").startswith(b"<?xml"):
        return ".xml"
    return ".csv" if any(sep in head for sep in b"\t;,") else None


def _emit(result):
    import json

    print("RESULT:" + json.dumps({"v": 2, **result}))


def _physical_memory():
    try:
        return os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
    except (AttributeError, ValueError, OSError):
        return None


def _memory_limit(ext):
    """2 GB for a PDF (one of 1,968 pages takes 0.35), three quarters of the computer's memory for others.

    A workbook of 23 MB with 4 million cells takes more than 7 GB, so a small fixed limit would stop real files.
    """
    limit = (_physical_memory() or 8192 * _MB) * 3 // 4
    return min(limit, 2048 * _MB) if ext == ".pdf" else limit


def _memory_used():
    """Bytes of memory this process holds, or None where the system does not say (Windows)."""
    if sys.platform.startswith("linux"):
        with open("/proc/self/statm") as fh:  # ru_maxrss starts with the memory of VS Code, which started us
            return int(fh.read().split()[1]) * os.sysconf("SC_PAGE_SIZE")
    if sys.platform == "darwin":
        import resource

        return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return None


class _MemoryGuard:
    """Ends the process with a clear answer when a file takes too much memory.

    macOS ignores memory limits a process sets for itself, and under such a limit on Linux the
    libraries written in C end without an answer, so a thread looks at the memory in use. Windows
    has no guard: there the limits below and the time limit of the extension have to do.
    """

    def __init__(self, limit):
        import threading

        self._limit = limit
        self._stopped = threading.Event()
        self._answer = threading.Lock()
        self.folder = None
        if _memory_used() is not None:
            threading.Thread(target=self._watch, daemon=True).start()

    def _watch(self):
        while not self._stopped.wait(0.05):
            if _memory_used() > self._limit:
                with self._answer:
                    if self._stopped.is_set():
                        return
                    _fail("memory", _too_much_memory(self._limit))
                    sys.stdout.flush()
                    if self.folder:
                        import shutil

                        shutil.rmtree(self.folder, ignore_errors=True)
                    os._exit(1)

    def stop(self):
        with self._answer:
            self._stopped.set()


def _too_much_memory(limit=None):
    size = f"more than {limit / 1024 / _MB:.0f} GB of memory" if limit else "more memory than there is"
    return f"This file needs {size} to convert, so the conversion was stopped. Split the file into parts and convert those."


def _fail(error_type, message):
    _emit({"ok": False, "error_type": error_type, "error": message})
    print(f"Error: {message}", file=sys.stderr)
    return 1


def _disable_transcription():
    """Audio transcription sends audio to Google's speech API; off unless enabled.

    Returns whether it is off for certain. Must run before markitdown is imported.
    """
    # The import of the library that talks to Google now fails, wherever markitdown does it.
    sys.modules["speech_recognition"] = None
    try:
        from markitdown._exceptions import MissingDependencyException
        import markitdown.converters._audio_converter as audio

        def _off(*_args, **_kwargs):
            raise MissingDependencyException("audio transcription disabled")

        audio.transcribe_audio = _off
        return "transcribe_audio" in audio.AudioConverter.convert.__code__.co_names
    except Exception:
        return False


# How a line ends in the result: as this system does it. engine/main.mjs sets it, because Python for WebAssembly does not know the system.
NEWLINE = None


def _write_output(output_path, text, no_clobber, part=None):
    """Write UTF-8 text atomically, keeping the target's permissions.

    no_clobber: fail with FileExistsError rather than replace an existing file
    (os.link is atomic and refuses an existing name). A symlinked target is
    written through, so the link survives.
    part: the name of the unfinished file. Who ends this process by force removes it.
    """
    import os
    import shutil
    import signal
    import tempfile

    if os.path.islink(output_path) and not no_clobber:
        with open(output_path, "w", encoding="utf-8", newline=NEWLINE) as fh:
            fh.write(text)
        return

    directory = os.path.dirname(os.path.abspath(output_path))
    if part:
        tmp = os.path.join(directory, os.path.basename(part))
        fd = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    else:
        fd, tmp = tempfile.mkstemp(dir=directory, suffix=".md.tmp")

    before = signal.getsignal(signal.SIGTERM)
    try:
        # Cancel ends this process with SIGTERM: as an exit, so that the clean-up below runs. Only
        # here: a conversion must end at once. (Windows ends a program without asking it.)
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline=NEWLINE) as fh:
                fh.write(text)
            if os.path.exists(output_path):
                shutil.copymode(output_path, tmp)
            else:
                umask = os.umask(0)
                os.umask(umask)
                os.chmod(tmp, 0o666 & ~umask)
            if no_clobber:
                try:
                    os.link(tmp, output_path)
                except FileExistsError:
                    raise
                except OSError:
                    # File system without hard links (FAT, some network shares).
                    try:
                        fh = open(output_path, "x", encoding="utf-8", newline=NEWLINE)
                    except FileExistsError:
                        raise  # a file of somebody else: never removed
                    try:
                        with fh:
                            fh.write(text)
                    except BaseException:
                        # A result that can't be written to its end is removed,
                        # but never a file this process did not make.
                        try:
                            os.unlink(output_path)
                        except OSError:
                            pass
                        raise
                os.unlink(tmp)
            else:
                os.replace(tmp, output_path)
        finally:
            signal.signal(signal.SIGTERM, before)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _limits():
    """markitdown 0.1.10 has limits made for servers: 345 pages of prose were too many. Older ones have none."""
    limits = {}
    try:
        from markitdown._pdf_limits import PdfLimits

        # markitdown reads the pages of ordinary text twice and counts both.
        limits["pdf_limits"] = PdfLimits(
            max_input_bytes=MAX_PDF_BYTES, max_chars_per_page=MAX_PDF_PAGE_CHARS,
            max_total_chars=2 * MAX_PDF_CHARS, max_output_chars=5 * MAX_PDF_CHARS)
    except (ImportError, TypeError):
        pass
    try:
        from markitdown._archive import ArchiveLimits

        limits["archive_limits"] = ArchiveLimits(
            max_member_bytes=MAX_MEMBER_BYTES, max_total_bytes=MAX_TOTAL_BYTES, max_entries=MAX_ZIP_FILES,
            max_compression_ratio=1100.0)  # deflate cannot pack tighter than 1032 to 1
    except (ImportError, TypeError):
        pass
    return limits


def _limit_message(text):
    """markitdown's words for a limit, in plain ones."""
    member = text.partition(": ")[2]
    for part, plain in (
        ("per-page character", f"One page of this PDF holds more than {MAX_PDF_PAGE_CHARS:,} characters, which is the limit."),
        ("PDF total character", f"This PDF holds more than {MAX_PDF_CHARS:,} characters, which is the limit. Split it into parts and convert those."),
        ("PDF output character", f"The text of this PDF is longer than {5 * MAX_PDF_CHARS:,} characters, which is the limit. Split it into parts and convert those."),
        ("PDF input byte", f"This PDF is larger than {MAX_PDF_BYTES // 1024 // _MB} GB, which is the limit. Split it into parts and convert those."),
        ("member size", f"A part of this file is larger than {MAX_MEMBER_BYTES // _MB} MB, which is the limit: {member}."),
        ("total expansion", f"This file is larger than {MAX_TOTAL_BYTES // 1024 // _MB} GB when unpacked, which is the limit."),
    ):
        if part in text:
            return plain
    return f"This file is over a limit of markitdown: {text}."


_engines = {}


def _engine(kind):
    """markitdown with all its converters ("any"), or only with those that read one format each ("one")."""
    if kind not in _engines:
        import markitdown
        from markitdown import converters

        try:
            from markitdown.converters import _xlsx_converter

            _sibling("cells").install(_xlsx_converter)
        except ImportError:  # no pandas, or a later markitdown has moved its module: only Excel is touched
            pass
        try:
            from markitdown.converters import _markdownify

            _sibling("tidy").install(_markdownify)
        except (ImportError, AttributeError):  # a later markitdown has changed the class: tables stay as it makes them
            pass
        try:
            from markitdown.converters import _markdownify

            _sibling("tidy").install_picture_links(_markdownify)
        except (ImportError, AttributeError):  # a later markitdown has changed the class: pictures stay as it makes them
            pass
        try:
            from markitdown.converters import _pptx_converter

            _sibling("tidy").install_pptx_pictures(_pptx_converter)
        except (ImportError, AttributeError):  # a later markitdown has changed the converter: PowerPoint pictures stay as it makes them
            pass

        if kind == "any":
            _engines[kind] = markitdown.MarkItDown(**_limits())
        else:
            _engines[kind] = markitdown.MarkItDown(enable_builtins=False, **_limits())
            for name in sorted(set(_CONVERTERS.values())):
                _engines[kind].register_converter(getattr(converters, name)())
    return _engines[kind]


def _run_markitdown(path, ext, options, charset=None, data=None):
    import io
    from markitdown import StreamInfo

    engine = _engine("one" if ext in _CONVERTERS else "any")
    # Inside a book (an EPUB) every picture link that is not to the web is dead; the same
    # is true of an EPUB inside a ZIP, which comes through here too.
    _sibling("tidy").in_book(ext == ".epub")
    # The picture converter takes GIF files too; it only does not know their name.
    info = StreamInfo(extension=".png" if ext == ".gif" else ext or None, charset=charset)
    if data is None:
        result = engine.convert_local(path, stream_info=info, keep_data_uris=options.keep_data_uris)
    else:
        result = engine.convert_stream(io.BytesIO(data), stream_info=info, keep_data_uris=options.keep_data_uris)
    return result.text_content or ""


def pdf_to_markdown(path, options, name):
    """(text, warnings) for a PDF. Every PDF comes through here, those inside a ZIP too."""
    engine = _sibling("pdf_engine")
    try:
        if options.pdf_markitdown:
            engine.refuse_greedy(path)
        else:
            text, warnings = engine.convert(path, headers=not options.pdf_drop_headers)
            print(f"{name}: read by LiteParse {engine.VERSION}", file=sys.stderr)
            return text, warnings + _count(_sibling("left_out").pdf_text, text)
    except engine.EngineFailed as exc:
        refused = Refused({"password": "password", "damaged": "corrupt", "greedy": "limit"}.get(exc.kind, "error"), exc.reason)
        if not exc.use_markitdown:
            raise refused from None
        try:
            text, warnings = _pdf_with_markitdown(path, options, name, exc.reason)
        except MemoryError:
            raise
        except Exception:
            raise refused from None
        return text, ["LiteParse could not read this PDF, so markitdown did. Compare the Markdown with the PDF."] + warnings
    except MemoryError:
        raise
    except Exception as exc:  # LiteParse is not there, or our own code stumbled
        try:
            engine.refuse_greedy(path)
        except engine.EngineFailed as greedy:
            raise Refused("limit", greedy.reason) from None
        if isinstance(exc, engine.EngineUnavailable):
            return _pdf_with_markitdown(path, options, name, str(exc))
        why = f"{type(exc).__name__}: {exc}"
        try:
            return _pdf_with_markitdown(path, options, name, why)
        except Exception as second:
            if _explain(second, ".pdf")[0] != "missing_dependency":
                raise
            raise Refused("error", f"This PDF could not be read. ({why})") from None  # the package we ship has no second reader
    return _pdf_with_markitdown(path, options, name, 'the setting "markitdown.pdfEngine"')


def _pdf_with_markitdown(path, options, name, why):
    left_out = _sibling("left_out")
    text = _run_markitdown(path, ".pdf", options)
    print(f"{name}: read by markitdown ({why})", file=sys.stderr)
    return text, _count(left_out.pdf_pages, path) + left_out.pdf_text(text)


def _count(counter, *args):
    """Counting what is missing never stops a conversion that worked."""
    try:
        return counter(*args)
    except Exception as exc:
        print(f"Could not check what was left out: {type(exc).__name__}: {exc}", file=sys.stderr)
        return []


def convert_file(path, ext, options, name):
    """(text, warnings) for one file called name. An empty text means that there is nothing to write; a warning says why."""
    if ext == ".zip":
        _identify(path, ext)
        return _convert_zip(path, options, name)
    ext, warnings = _identify(path, ext)
    left_out = _sibling("left_out")
    if ext == ".pdf":
        text, more = pdf_to_markdown(path, options, name)
    elif ext in _TEXT:
        text, more = _convert_text(path, ext, options)
    else:
        text, more = _run_markitdown(path, ext, options), []
        if ext in _PICTURES and not text.strip():
            more = [_picture_facts(path, ext)]
        elif ext in _SOUNDS and not text.strip():
            more = ["No speech was recognised in this sound file." if options.transcribe else
                    'Speech is written down only when the setting "markitdown.audioTranscription" is on. It sends the sound to Google.']
        elif ext in _ZIP_FORMATS:
            more = _count(left_out.office, path, ext, text)
        elif ext == ".msg":
            more = _count(left_out.mail, path, text)
    warnings = warnings + more
    if not text.strip() and not warnings:
        warnings = ["There is no text in this file."]
    return text, warnings


def _convert_text(path, ext, options):
    text_files, left_out = _sibling("text_files"), _sibling("left_out")
    with open(path, "rb") as fh:
        data = fh.read()
    charset, warnings, readable = text_files.read_encoding(data, ext)
    if ext == ".csv":
        table = text_files.csv_with_commas(readable.decode(charset))
        if table is not None:
            charset, readable = "utf-8", table.encode("utf-8")
    elif ext in (".html", ".htm"):
        warnings = warnings + _count(left_out.html, readable, options.keep_data_uris)
    elif ext == ".ipynb":
        with_results, more = left_out.notebook(readable.decode(charset))
        warnings = warnings + more
        if with_results is not None:
            charset, readable = "utf-8", with_results.encode("utf-8")
    return _run_markitdown(path, ext, options, charset, None if readable is data else readable), warnings


def _picture_facts(path, ext):
    """Why a picture gives nothing, with what is known about it: size, date and camera."""
    facts = []
    try:
        from PIL import Image
    except ImportError:
        return "Text in pictures is not read yet."
    Image.MAX_IMAGE_PIXELS = None  # only the file's header is read here, however large the picture is
    try:
        with Image.open(path) as picture:
            facts.append(f"{picture.width} x {picture.height} pixels")
            # For a PNG or GIF this would unpack the whole picture, and cameras write JPEG.
            exif = picture.getexif() if picture.format in ("JPEG", "MPO") else Image.Exif()
    except Exception:
        raise Refused("corrupt", f"This {ext} file is damaged or not really a picture.") from None
    try:
        taken = str(exif.get_ifd(0x8769).get(0x9003) or "")[:10].replace(":", "-").strip("\0 -0")
        maker, model = (str(exif.get(tag) or "").strip("\0 ") for tag in (0x010F, 0x0110))
        camera = model if model.lower().startswith(maker.lower()) else f"{maker} {model}".strip()
        facts += ([f"taken on {taken}"] if taken else []) + ([f"with {camera}"] if camera else [])
    except Exception:
        pass
    return f"Text in pictures is not read yet. The picture: {', '.join(facts)}."


def _convert_zip(path, options, name):
    import shutil
    import tempfile
    import zipfile

    left_out = _sibling("left_out")
    if options.zip_depth >= MAX_ZIP_DEPTH:
        raise Refused("limit", f"ZIP files are opened {MAX_ZIP_DEPTH} deep, not deeper.")
    sections, warnings, silent, skipped = [], [], [], []
    folder = tempfile.mkdtemp(prefix="markitdown-")
    outermost = _guard is not None and _guard.folder is None
    if outermost:
        _guard.folder = folder
    options.zip_depth += 1
    try:
        with zipfile.ZipFile(path) as archive:
            members = [m for m in archive.infolist() if not m.is_dir() and not _is_system_file(m.filename)]
            if len(members) > MAX_ZIP_FILES:
                raise Refused("limit", f"This ZIP file holds more than {MAX_ZIP_FILES:,} files, which is the limit.")
            for number, member in enumerate(members):
                ext = os.path.splitext(member.filename)[1].lower()
                # The name inside a ZIP is not to be trusted as a path.
                safe = ext if ext[1:].isalnum() and ext.isascii() and len(ext) < 12 else ""
                copy = os.path.join(folder, f"member{number}{safe}")
                try:
                    _unpack(archive, member, copy, options)
                    real = _type_of(copy, ext)
                    if real != ext:
                        ext = real
                        os.rename(copy, copy := os.path.join(folder, f"member{number}{ext}"))
                    text, more = convert_file(copy, ext, options, member.filename)
                except MemoryError:
                    raise
                except Exception as exc:
                    skipped.append(f"{member.filename}: {_explain(exc, ext)[1]}")
                    continue
                finally:
                    try:
                        os.unlink(copy)
                    except OSError:
                        pass  # Windows keeps a file that is still open; the folder goes at the end
                if text.strip():
                    sections.append(f"## File: {member.filename}\n\n{text.strip()}")
                    warnings += [f"{member.filename}: {warning}" for warning in more]
                elif ext in _PICTURES | _SOUNDS:
                    silent.append(member.filename)
                else:
                    skipped.append(f"{member.filename}: {' '.join(more)}")
    finally:
        options.zip_depth -= 1
        shutil.rmtree(folder, ignore_errors=True)
        if outermost:
            _guard.folder = None
    notes = []
    if len(skipped) == 1:
        notes = [f"1 file was left out. {skipped[0]}"]
    elif skipped:
        notes = [f"{len(skipped):,} files were left out."] + skipped
    if silent:
        what = left_out.count(len(silent), "picture or sound", "pictures and sounds")
        why = "is left out, because it gave no text" if len(silent) == 1 else "are left out, because they gave no text"
        notes.append(f"{what} {why}: {left_out.names(silent)}.")
    notes += warnings
    if not sections:
        return "", notes or ["This ZIP file is empty."]
    return "\n\n".join([f"Content from the zip file `{name}`:"] + sections), notes


def _is_system_file(name):
    """Files that macOS and Windows put into a ZIP by themselves."""
    base = name.replace("\\", "/").rsplit("/", 1)[-1]
    return name.startswith("__MACOSX/") or base in (".DS_Store", "Thumbs.db", "desktop.ini")


def _unpack(archive, member, target, options):
    import zipfile

    if member.flag_bits & 1:
        raise Refused("password", "it is protected with a password.")
    if member.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
        raise Refused("unsupported", "it is packed in a way that is not read here.")
    size = 0
    with archive.open(member) as source, open(target, "wb") as out:
        while chunk := source.read(_MB):
            size += len(chunk)
            options.zip_bytes += len(chunk)
            if size > MAX_MEMBER_BYTES:
                raise Refused("limit", f"it is larger than {MAX_MEMBER_BYTES // _MB} MB, which is the limit.")
            if options.zip_bytes > MAX_TOTAL_BYTES:
                raise Refused("limit", f"the ZIP file is larger than {MAX_TOTAL_BYTES // 1024 // _MB} GB when unpacked, which is the limit.")
            out.write(chunk)


def _explain(exc, ext):
    """(error_type, sentence) for whatever a conversion raised."""
    if isinstance(exc, Refused):
        return exc.error_type, str(exc)
    if isinstance(exc, MemoryError):
        return "memory", _too_much_memory()
    causes = [attempt.exc_info[1] for attempt in getattr(exc, "attempts", None) or [] if attempt.exc_info] or [exc]
    for cause in causes:
        name, text = type(cause).__name__, f"{cause!r}"
        if isinstance(cause, MemoryError):
            return "memory", _too_much_memory()
        if name == "MissingDependencyException":
            return "missing_dependency", f'A part that reads {ext} files is missing. Run "MarkItDown: Rebuild Environment".'
        if "LimitExceeded" in name:
            return "limit", _limit_message(str(cause))
        if ext == ".pdf" and "PDFPasswordIncorrect" in text or ext == ".xls" and "encrypted" in text:
            return "password", f"This {ext} file is protected with a password. Save a copy without the password and convert that."
    if isinstance(exc, OSError) and ext not in _CONVERTERS:
        return "error", str(exc)
    if type(exc).__name__ == "UnsupportedFormatException" and ext not in _CONVERTERS:
        return "unsupported", "Files of this type are not converted."
    first = causes[0]
    reason = f"{type(first).__name__}: {first}".splitlines()[0][:100]
    if type(exc).__name__ == "FileConversionException" and ext in _CONVERTERS and ext not in _SOUNDS:
        return "corrupt", f"This {ext} file could not be read. It is probably damaged. ({reason})"
    if type(exc).__name__ == "FileConversionException":
        return "conversion", f"This {ext} file could not be converted. ({reason})"
    return "error", str(exc) or reason


_guard = None


def cmd_convert(input_path, output_path, no_clobber=False, part=None, **choices):
    global _guard
    ext = os.path.splitext(input_path)[1].lower()
    _guard = _MemoryGuard(_memory_limit(ext))
    try:
        options = Options(**choices)
        if not options.transcribe and not _disable_transcription() and input_path.lower().endswith(_MAY_HOLD_SOUND):
            return _fail("error", (
                "The installed markitdown is newer than this extension knows, so audio transcription "
                "could not be switched off for certain. Nothing was converted or sent."
            ))
        text, warnings = convert_file(input_path, ext, options, os.path.basename(input_path))
        _guard.stop()
        chars = len(text.strip())
        if chars:
            _write_output(output_path, text, no_clobber, part)
        print(f"CHARS:{chars}")
        _emit({"ok": True, "chars": chars, "warnings": warnings})
        return 0
    except FileExistsError:
        _guard.stop()
        return _fail("exists", f"{output_path} already exists")
    except Exception as exc:
        _guard.stop()
        return _fail(*_explain(exc, ext))


def main(argv):
    if not argv:
        print("Error: no subcommand (expected 'check' or 'convert')", file=sys.stderr)
        return 2
    sub = argv[0]
    if sub == "check":
        return cmd_check()
    if sub == "convert":
        flags = {a for a in argv[1:] if a.startswith("--")}
        part = next((a for a in flags if a.startswith("--part=")), None)
        flags.discard(part)
        paths = [a for a in argv[1:] if not a.startswith("--")]
        unknown = flags - {"--keep-data-uris", "--transcribe", "--no-clobber", "--pdf-markitdown", "--pdf-drop-headers"}
        if len(paths) != 2 or unknown:
            print("Error: convert [--keep-data-uris] [--transcribe] [--no-clobber] [--pdf-markitdown] [--pdf-drop-headers] [--part=NAME] <input_path> <output_path>", file=sys.stderr)
            return 2
        return cmd_convert(
            paths[0], paths[1],
            keep_data_uris="--keep-data-uris" in flags,
            transcribe="--transcribe" in flags,
            no_clobber="--no-clobber" in flags,
            pdf_markitdown="--pdf-markitdown" in flags,
            pdf_drop_headers="--pdf-drop-headers" in flags,
            part=part and part.partition("=")[2],
        )
    print(f"Error: unknown subcommand '{sub}'", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
