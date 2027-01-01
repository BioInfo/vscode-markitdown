# Roadmap

What's planned for MarkItDown for VS Code, roughly in this order. There are no dates. If you want something here sooner, or it's missing, [open an issue](https://github.com/BioInfo/vscode-markitdown/issues/new/choose).

## Next

- **A report after converting a folder.** Which file gave which result, what was skipped and why. An output folder that keeps the subfolders of the source.
- **Convert the open file.** Convert the open PDF or picture from the Command Palette. `~` and `${workspaceFolder}` in the output folder.
- **Setup without Python.** The extension asks once, then fetches a pinned and checked copy of [uv](https://docs.astral.sh/uv/), which brings its own Python.
- **Text from scans and pictures**, read on your computer.
- **Pictures from documents** saved beside the Markdown, with links that work.

## Later

- Better tables from PDFs, especially tables with no lines between the rows.
- Speech to text on your computer, in place of Google's service.
- Older and open formats: `.doc`, `.odt`, `.rtf`.
- Web addresses and feeds, with their own command.
- A tool that lets the AI in your editor read Word, Excel and slides from the workspace.

## Not planned

- Accounts, usage limits or usage tracking.
- Sending files to a cloud service or an AI model by default.
- Editing Office files, or turning Markdown into Word. Other extensions do that well.

## How to help

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to build and test. Good places to start:

- Files that convert badly, if you can share them. If a table comes out wrong or a PDF is missing text, attach the file.
- Reports from systems that are hard to test here: WSL, Codespaces, Windows on ARM, computers behind a company proxy.
- Issues marked [good first issue](https://github.com/BioInfo/vscode-markitdown/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
