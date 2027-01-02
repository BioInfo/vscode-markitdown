"""The result is written whole or not at all: after a stop, and on a full disk.

Run by scripts/functional-test.mjs with the test environment's Python: write-test.py <runner.py> <folder>
"""
import errno
import os
import signal
import subprocess
import sys
import tempfile

runner_folder = os.path.dirname(os.path.abspath(sys.argv[1]))
sys.path.insert(0, runner_folder)
import markitdown_runner as runner  # noqa: E402

wrong = []


def check(what, ok):
    print(("ok    " if ok else "WRONG ") + what)
    if not ok:
        wrong.append(what)


SLOW = """
import os, sys, time
sys.path.insert(0, sys.argv[1])
import markitdown_runner as runner
def slow(*args, **kw):
    print("writing", flush=True)
    time.sleep(20)
os.link = os.replace = slow
if sys.argv[3] == "no links":  # the result is written in place, under its final name
    def no_link(*args, **kw):
        raise OSError("no hard links here")
    def slow_open(path, mode="r", *args, **kw):
        file = open(path, mode, *args, **kw)
        if mode == "x":
            file.write("te")
            file.flush()
            file = type("Slow", (), {"__enter__": lambda self: self, "__exit__": lambda *a: None, "write": slow})()
        return file
    os.link, runner.open = no_link, slow_open
runner._write_output(sys.argv[2], "text", sys.argv[3] != "replace")
"""

if os.name != "nt":  # Windows ends a program without asking it
    for how in ("new", "replace", "no links"):
        with tempfile.TemporaryDirectory() as folder:
            command = [sys.executable, "-c", SLOW, runner_folder, os.path.join(folder, "a.md"), how]
            with subprocess.Popen(command, stdout=subprocess.PIPE, text=True) as child:
                child.stdout.readline()
                child.send_signal(signal.SIGTERM)
                code = child.wait(10)
            check(f"stopped while writing ({how}): no file stays, {os.listdir(folder)}", os.listdir(folder) == [])
            check(f"stopped while writing ({how}): the program does not end as if all were well", code != 0)

with tempfile.TemporaryDirectory() as folder:
    # A disk without hard links that is full: the cut-off file must not stay under the final name.
    def no_link(*args, **kw):
        raise OSError(errno.EPERM, "no hard links here")

    real_link, real_open = os.link, open

    class Full:
        def __init__(self, file):
            self.file = file

        def __enter__(self):
            return self

        def __exit__(self, *args):
            self.file.close()

        def write(self, text):
            self.file.write(text[:3])
            self.file.flush()
            raise OSError(errno.ENOSPC, "No space left on device")

    def full_open(path, mode="r", *args, **kw):
        file = real_open(path, mode, *args, **kw)
        return Full(file) if mode == "x" else file

    target = os.path.join(folder, "b.md")
    os.link = no_link
    runner.open = full_open
    try:
        runner._write_output(target, "a longer text", True)
        check("a full disk is an error", False)
    except OSError as exc:
        check("a full disk is an error", exc.errno == errno.ENOSPC)
    check(f"full disk: no cut-off file stays, {os.listdir(folder)}", os.listdir(folder) == [])

    # A file of somebody else with this name is never removed.
    with real_open(target, "w") as file:
        file.write("mine")
    try:
        runner._write_output(target, "text", True)
        check("a name that is taken is an error", False)
    except FileExistsError:
        pass
    with real_open(target) as file:
        check("a file that was there stays", file.read() == "mine")
    os.link = real_link
    del runner.open

    runner._write_output(os.path.join(folder, "c.md"), "text", True)
    check("control: a result is written", sorted(os.listdir(folder)) == ["b.md", "c.md"])

with tempfile.TemporaryDirectory() as folder:
    # The name of the unfinished file comes from the extension, which removes it when it had to kill the runner.
    seen = []
    real_link = os.link

    def watched(source, target, *args, **kw):
        seen.append(os.path.basename(source))
        return real_link(source, target, *args, **kw)
    os.link = watched
    runner._write_output(os.path.join(folder, "d.md"), "text", True, ".mine.tmp")
    os.link = real_link
    check(f"--part names the unfinished file: {seen}", seen == [".mine.tmp"])
    check("and nothing but the result stays", os.listdir(folder) == ["d.md"])
    with open(os.path.join(folder, ".mine.tmp"), "w") as file:
        file.write("mine")
    try:
        runner._write_output(os.path.join(folder, "e.md"), "text", False, ".mine.tmp")
        check("a file that has that name is an error", False)
    except FileExistsError:
        pass
    with open(os.path.join(folder, ".mine.tmp")) as file:
        check("and it stays as it was", file.read() == "mine")
    runner._write_output(os.path.join(folder, "f.md"), "text", False, "../outside.tmp")
    check("the unfinished file never lies in another folder", os.path.exists(os.path.join(folder, "f.md")) and not os.path.exists(os.path.join(os.path.dirname(folder), "outside.tmp")))

with tempfile.TemporaryDirectory() as folder:
    # Each of the three ways to write ends its lines as NEWLINE says.
    runner.NEWLINE = "\r\n"
    runner._write_output(os.path.join(folder, "g.md"), "a\nb\n", True)
    os.link = no_link
    runner._write_output(os.path.join(folder, "h.md"), "a\nb\n", True)
    os.link = real_link
    names = ["g.md", "h.md"]
    if os.name != "nt":
        os.symlink(os.path.join(folder, "target.md"), os.path.join(folder, "i.md"))
        runner._write_output(os.path.join(folder, "i.md"), "a\nb\n", False)
        names.append("i.md")
    runner.NEWLINE = None
    for name in names:
        with open(os.path.join(folder, name), "rb") as file:
            check(f"line ends in {name}", file.read() == b"a\r\nb\r\n")

print(f"{len(wrong)} wrong" if wrong else "ok")
sys.exit(1 if wrong else 0)
