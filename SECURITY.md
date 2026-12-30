# Security

## Reporting a problem

Please don't put the details in a public issue. [Open an issue](https://github.com/BioInfo/vscode-markitdown/issues/new) that says you found a security problem and nothing more, and we'll set up a private way to send them. We will respond within 48 hours.

It helps to have the steps to reproduce, what an attacker could do with it, and a fix if you have one.

## What the extension does on your machine

- It converts files on your machine with Python, in a virtual environment inside VS Code's global storage. All VS Code windows share that environment.
- It does not collect or send usage data.
- It contacts the package index (PyPI, or the mirror you set) to install or upgrade markitdown. If you use uv and have no suitable Python, uv may download one.
- Audio transcription is off by default. When you turn it on, it sends the audio to Google's speech recognition service.

**It is not a sandbox.** Documents are parsed with your user's permissions, so only convert files you trust.

## Protections

- File paths go to Python as process arguments with no shell, so a filename can't run a command.
- Python starts in isolated mode (`-I`) with `PYTHONPATH`, `PYTHONHOME` and `PIP_USER` removed.
- Child processes start in the extension's storage folder, not the workspace. Windows looks for a bare `python` in the current folder first.
- A conversion stops after 600 seconds by default (`markitdown.conversionTimeoutSeconds`). Timeouts and cancelling stop the child processes too.
- Output is capped at 10 MB per stream, and the log is cleared at 10,000 lines.
- A file that is not the type its extension claims is rejected.
- Output is written in one step and keeps the existing file's permissions. With overwrite off, an existing file is never replaced.
- In Restricted Mode, `audioTranscription`, `outputDirectory`, `overwriteExisting` and `keepDataUris` come from your user settings only, so a cloned repository can't change them. Virtual workspaces are not supported.

## Dependencies

- Python 3.10 or newer, or uv.
- markitdown 0.1.x with the docx, pptx, xlsx, xls, pdf, outlook and audio-transcription extras. Versions are not hash-pinned, and packages upgrade within 0.1.x when a new extension version changes the install spec.

Past security fixes are in the [changelog](CHANGELOG.md).
