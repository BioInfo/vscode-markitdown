"""For the tests in Python: runs the shipped runner the way the extension does, and makes small files to feed it.

Every file is made here, from nothing but the words in the tests.
"""
import json
import os
import struct
import subprocess
import sys
import zlib


class Answer:
    def __init__(self, path, env=None, args=(), code=None):
        runner, folder = sys.argv[1:3]
        out = os.path.join(folder, os.path.basename(path) + ".md")
        if os.path.exists(out):
            os.unlink(out)
        command = [sys.executable, "-I", "-X", "utf8"]
        if code:  # changes something in the runner first, to make a limit small enough to reach
            setup = ("import importlib.util, sys\ns = importlib.util.spec_from_file_location('runner', sys.argv[1])\n"
                     "runner = importlib.util.module_from_spec(s); s.loader.exec_module(runner)\n")
            command += ["-c", f"{setup}{code}\nsys.exit(runner.main(sys.argv[2:]))"]
        run = subprocess.run(command + [runner, "convert", *args, path, out], capture_output=True, encoding="utf-8",
                             env={**os.environ, "LC_ALL": "C.UTF-8", "ORT_DISABLE_TELEMETRY": "1", **(env or {})})
        lines = [line for line in run.stdout.splitlines() if line.startswith("RESULT:")]
        assert lines, f"{path}: no RESULT line. {run.stderr[-500:]}"
        self.result = json.loads(lines[-1][len("RESULT:"):])
        self.log = run.stderr
        self.ok = self.result["ok"]
        self.error = self.result.get("error", "")
        self.warnings = self.result.get("warnings", [])
        self.said = " | ".join(self.warnings)
        self.written = os.path.exists(out)
        self.text = open(out, encoding="utf-8").read() if self.written else ""

    def __str__(self):
        return f"{self.result} {self.text[:300]!r}"


def save(name, data):
    path = os.path.join(sys.argv[2], name)
    with open(path, "wb") as fh:
        fh.write(data)
    return path


def pdf(pages, repeat=1):
    """Pages: a string of text, None for a picture as a scanner makes it, "" for a blank page. Lines are cut at a newline."""
    objects = [b"<</Type/Catalog/Pages 2 0 R>>", None, b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
               b"<</Type/XObject/Subtype/Image/Width 8/Height 8/ColorSpace/DeviceGray/BitsPerComponent 8/Length 64>>\nstream\n"
               + bytes(range(64)) + b"\nendstream"]
    kids = []
    for page in pages * repeat:
        if page is None:
            body = b"q 600 0 0 780 0 0 cm /I1 Do Q"
        else:
            lines = page.split("\n") if page else []
            body = b"BT /F1 9 Tf 12 TL 40 760 Td " + b" ".join(b"(" + line.encode("latin-1") + b") Tj T*" for line in lines) + b" ET"
        body = zlib.compress(body)
        objects.append(b"<</Length %d/Filter/FlateDecode>>\nstream\n" % len(body) + body + b"\nendstream")
        objects.append(b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>/XObject<</I1 4 0 R>>>>/Contents %d 0 R>>" % len(objects))
        kids.append(b"%d 0 R" % len(objects))
    objects[1] = b"<</Type/Pages/Count %d/Kids[%s]>>" % (len(kids), b" ".join(kids))
    out, places = bytearray(b"%PDF-1.4\n"), []
    for number, body in enumerate(objects, 1):
        places.append(len(out))
        out += b"%d 0 obj\n" % number + body + b"\nendobj\n"
    start = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1) + b"".join(b"%010d 00000 n \n" % place for place in places)
    out += b"trailer\n<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % (len(objects) + 1, start)
    return bytes(out)


def ole(streams):
    """An OLE file, the container of .msg and of password-protected Office files. Keys: "name" or "folder/name"."""
    entries, tree = [("Root Entry", 5, None)], {}
    for path, data in streams.items():
        folder, _, name = path.rpartition("/")
        if folder and folder not in tree:
            tree[folder] = []
            entries.append((folder, 1, None))
            tree.setdefault("", []).append(len(entries) - 1)
        entries.append((name, 2, data))
        tree.setdefault(folder, []).append(len(entries) - 1)
    free, end = 0xFFFFFFFF, 0xFFFFFFFE
    fat, body, starts = [0xFFFFFFFD], b"", {}

    def add(data):
        nonlocal body
        first, count = len(fat), (len(data) + 511) // 512
        fat.extend([first + i + 1 for i in range(count - 1)] + [end])
        body += data.ljust(count * 512, b"\0")
        return first

    for number, (_, kind, data) in enumerate(entries):
        if kind == 2:  # shorter streams would need the second, small table
            starts[number] = (add(data.ljust(4096, b"\0")), max(4096, len(data)))
    right, child = {}, {}
    for folder, members in tree.items():
        parent = 0 if not folder else next(i for i, e in enumerate(entries) if e[0] == folder)
        members.sort(key=lambda i: (len(entries[i][0]), entries[i][0].upper()))
        child[parent] = members[0]
        right.update(zip(members, members[1:]))
    directory = b""
    for number, (name, kind, _) in enumerate(entries):
        raw = name.encode("utf-16-le") + b"\0\0"
        start, size = starts.get(number, (end if number == 0 else 0, 0))
        directory += raw.ljust(64, b"\0") + struct.pack("<HBBIII", len(raw), kind, 1, free, right.get(number, free), child.get(number, free))
        directory += b"\0" * 36 + struct.pack("<IQ", start, size)
    first_directory = add(directory)
    assert len(fat) <= 128, "too much for one table"
    header = bytes.fromhex("D0CF11E0A1B11AE1") + b"\0" * 16 + struct.pack("<HHHHH", 0x3E, 3, 0xFFFE, 9, 6) + b"\0" * 6
    header += struct.pack("<IIIIIIIII", 0, 1, first_directory, 0, 4096, end, 0, end, 0) + struct.pack("<I", 0) + b"\xff" * 432
    return header + struct.pack("<128I", *fat, *[free] * (128 - len(fat))) + body
