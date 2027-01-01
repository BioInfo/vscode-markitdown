"""A picture or a sound that gives no text writes no file and says why (MD-04).

Run by scripts/functional-test.mjs with the test environment's Python: nothing-to-convert-test.py <runner.py> <folder>
"""
import io
import shutil
import struct
import sys
import wave
import zipfile
import zlib

from PIL import Image

from runner_cli import Answer, save

EXIFTOOL = shutil.which("exiftool")  # markitdown takes facts about pictures and sounds from it where it is installed


def picture(kind, **options):
    out = io.BytesIO()
    Image.new("RGB", (40, 30), "teal").save(out, kind, **options)
    return out.getvalue()


exif = Image.Exif()
exif[0x010F], exif[0x0110] = "Example", "Example One"
exif.get_ifd(0x8769)[0x9003] = "2026:05:04 10:11:12"
sound = io.BytesIO()
with wave.open(sound, "wb") as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(8000)
    w.writeframes(b"\0\1" * 8000)
files = {"a.gif": picture("GIF"), "b.png": picture("PNG"), "c.jpg": picture("JPEG", exif=exif), "d.jpeg": picture("JPEG"), "e.wav": sound.getvalue()}

if not EXIFTOOL:
    for name, data in files.items():
        a = Answer(save(name, data))
        assert a.ok and a.result["chars"] == 0 and not a.written and len(a.warnings) == 1, f"{name}: {a}"
        if name == "e.wav":
            assert "audioTranscription" in a.said and "Google" in a.said, a
        else:
            assert "Text in pictures is not read yet" in a.said and "40 x 30 pixels" in a.said, a
        if name == "c.jpg":
            assert "taken on 2026-05-04" in a.said and "with Example One" in a.said, a

    # Inside a ZIP they are named, and the rest converts.
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w") as archive:
        for name, data in files.items():
            archive.writestr(name, data)
        archive.writestr("page.html", "<h1>Title</h1>")
    a = Answer(save("mixed.zip", packed.getvalue()))
    assert "# Title" in a.text and "5 pictures and sounds" in a.said and all(name in a.said for name in files), a

# Nothing written also means that a file from before stays.
for name, data in (("empty.csv", b""), ("empty.html", b"<html><body></body></html>")):
    a = Answer(save(name, data))
    assert a.ok and a.result["chars"] == 0 and not a.written and "no text" in a.said, a
# A picture too large to open is still a picture: 200 megapixels, of which the test needs only the first lines of the file.
if not EXIFTOOL:
    header = struct.pack(">IIBBBBB", 20000, 10000, 8, 0, 0, 0, 0)
    chunks = [(b"IHDR", header), (b"IDAT", zlib.compress(b"\0" * 100)), (b"IEND", b"")]
    huge = b"\x89PNG\r\n\x1a\n" + b"".join(struct.pack(">I", len(d)) + k + d + struct.pack(">I", zlib.crc32(k + d)) for k, d in chunks)
    a = Answer(save("huge.png", huge))
    assert a.ok and "20000 x 10000 pixels" in a.said and "Bomb" not in a.log, (a, a.log)

# What is not a picture is an error, not a picture without text.
a = Answer(save("broken.png", b"\x89PNG\r\n\x1a\n" + b"nothing" * 20))
assert (not a.ok and "damaged" in a.error) or EXIFTOOL, a
print("ok")
sys.exit(0)
