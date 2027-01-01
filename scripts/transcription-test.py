"""With audio transcription off, no sound may reach Google's service, whatever markitdown looks like inside.

Run by scripts/functional-test.mjs with the test environment's Python: transcription-test.py <runner.py> <folder>
"""
import contextlib
import importlib.util
import io
import os
import sys
import wave
import zipfile

runner_path, folder = sys.argv[1:3]
spec = importlib.util.spec_from_file_location("runner", runner_path)
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)

sound = os.path.join(folder, "tone.wav")
with wave.open(sound, "wb") as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(8000)
    w.writeframes(b"\0\1" * 8000)
archive = os.path.join(folder, "tone.zip")
with zipfile.ZipFile(archive, "w") as z:
    z.write(sound, "tone.wav")
page = os.path.join(folder, "tone.html")
with open(page, "w") as f:
    f.write("<h1>Title</h1>")


def convert(path):
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        code = runner.cmd_convert(path, path + ".md")
    return code, out.getvalue()


code, out = convert(sound)
assert code == 0, f"a sound file converts with transcription off: {out}"
assert sys.modules.get("speech_recognition") is None, "the library that talks to Google was loaded"

# A later markitdown that no longer has the function the runner replaces.
import markitdown.converters._audio_converter as audio  # noqa: E402


def later_convert(self, file_stream, stream_info, **kwargs):
    raise SystemExit("the sound reached the converter")


audio.AudioConverter.convert = later_convert
video = os.path.join(folder, "tone.mp4")  # not offered, but markitdown takes its sound
with open(video, "wb") as f:
    f.write(b"\0\0\0\x18ftypmp42")
for path in (sound, archive, video):
    code, out = convert(path)
    assert code == 1 and "transcription" in out, f"{path} is refused with a reason: {out}"
code, out = convert(page)
assert code == 0, f"other files still convert: {out}"
print("ok")
