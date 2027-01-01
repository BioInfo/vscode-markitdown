# Security

## Reporting a problem

Please don't put the details in a public issue. [Report it privately on GitHub](https://github.com/BioInfo/vscode-markitdown/security/advisories/new). Only the maintainer sees it. We will respond within 48 hours.

It helps to have the steps to reproduce, what an attacker could do with it, and a fix if you have one.

## What the extension does on your machine

- It converts files on your machine with Python, in a virtual environment inside VS Code's global storage. All VS Code windows share that environment.
- It has no usage tracking. From 0.5.0 on it also switches off the tracking in onnxruntime, a Microsoft library that markitdown loads. [Versions up to 0.4.2](#what-042-and-earlier-could-send) didn't.
- It contacts the package index (PyPI, or the mirror you set) to install or upgrade markitdown and LiteParse. If you use uv and have no suitable Python, uv may download one.
- Audio transcription is off by default. When you turn it on, it sends the audio to Google's speech recognition service.

## What 0.4.2 and earlier could send

Versions up to 0.4.2 could send usage data to Microsoft. We said they didn't, and that was wrong. onnxruntime 1.29.0 and newer sends a message to `mobile.events.data.microsoft.com` when it starts, unless a setting turns that off. Versions up to 0.4.2 didn't set it.

- **Who it affects:** Macs with an Apple chip and Linux, with Python 3.11 or newer, if the extension built or updated its Python environment on or after August 17, 2026. That's the day onnxruntime 1.29.0 came out. Every version of the extension installs the newest onnxruntime it can get, so older versions of the extension can have it too. Intel Macs and Python 3.10 get an older onnxruntime without this message.
- **What is in it**, going by the source code of onnxruntime 1.32.0: the operating system and its version, the processor and how many cores it has, the amount of memory, whether it runs in a container or a virtual machine, the name of the program (Python), the onnxruntime version, a random number for the session, and a hashed ID that stays the same on your machine. The message has no file names and nothing from your files. Microsoft's server also sees your IP address, as with any connection.
- **What we saw:** converting a 492-page PDF on Linux opened one connection to that address. Three short runs opened none. We didn't read the message. We haven't tested a Mac.
- **Windows:** the Windows packages of onnxruntime up to 1.32.0 don't contain that address. They write events to the Windows event log system instead. We haven't tested what Windows does with them.
- **Since 0.5.0** the extension sets `ORT_DISABLE_TELEMETRY=1` for every Python it starts. On Linux we converted the same PDF, a table, a scan and a locked file with both PDF engines, and no connection was opened. On an older version you can set that variable yourself before you start VS Code.

## Limits

**It is not a sandbox.** Documents are parsed with your user's permissions, so only convert files you trust.

## Protections

- File paths go to Python as process arguments with no shell, so a filename can't run a command.
- Python starts in isolated mode (`-I`) with `PYTHONPATH`, `PYTHONHOME` and `PIP_USER` removed.
- Child processes start in the extension's storage folder, outside the workspace. Windows looks for a bare `python` in the current folder first.
- A conversion stops after 600 seconds by default (`markitdown.conversionTimeoutSeconds`). Timeouts and cancelling stop the child processes too.
- Output is capped at 10 MB per stream, and the log is cleared at 10,000 lines.
- A PDF, Office, EPUB or MSG file that is damaged or isn't what its extension says is rejected, inside a ZIP too.
- Files that unpack to a very large size are refused. On Linux and macOS a conversion also stops when it takes too much memory: 2 GB for a PDF, three quarters of the computer's memory for other files. Windows has no such limit yet.
- Output is written in one step and keeps the existing file's permissions. With overwrite off, an existing file is never replaced.
- In Restricted Mode, `audioTranscription`, `outputDirectory`, `overwriteExisting` and `keepDataUris` come from your user settings only, so a cloned repository can't change them. Virtual workspaces are not supported.

## Dependencies

- Python 3.10 to 3.14, or uv. Up to 3.13 on Macs with an Intel chip or macOS 13, and from 3.11 on Windows on ARM.
- LiteParse 2.26.0 for PDFs.
- markitdown 0.1.x with the docx, pptx, xlsx, xls, pdf, outlook and audio-transcription extras. Packages are not checked against hashes. A new extension version that asks for other packages builds a new environment with the newest markitdown 0.1.x.

Past security fixes are in the [changelog](CHANGELOG.md).
