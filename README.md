# MarkItDown for VS Code

[![Version](https://vsmarketplacebadges.dev/version/bioinfo.markitdown-vscode.png?style=flat-square&label=Version&color=007ACC)](https://marketplace.visualstudio.com/items?itemName=bioinfo.markitdown-vscode) [![Installs](https://vsmarketplacebadges.dev/installs/bioinfo.markitdown-vscode.png?style=flat-square&label=Installs&color=007ACC)](https://marketplace.visualstudio.com/items?itemName=bioinfo.markitdown-vscode) [![License: MIT](https://img.shields.io/github/license/BioInfo/vscode-markitdown?style=flat-square&label=License&color=007ACC)](LICENSE)

Convert PDF, Word, Excel, PowerPoint and other files to Markdown with a right-click. The conversion runs on your computer.

<img src="https://raw.githubusercontent.com/BioInfo/vscode-markitdown/main/images/page-and-markdown.png" alt="A table on a PDF page. Below it, the Markdown the extension made from it, with the same numbers in the same rows." width="100%" />

*Page 6 of the [2022 financial statements](https://www.federalreserve.gov/aboutthefed/files/combinedfinstmt2022.pdf) of the Federal Reserve Banks, and the Markdown made from it.*

- **One file or a whole folder**, with one progress bar that you can cancel
- **Works right after installing**, also offline. You don't need Python
- **Tells you what's missing**, such as [scanned pages and pictures](#what-it-cant-do-yet)
- **Keeps your files**: a Markdown file that's already there isn't overwritten unless you ask for it

## Convert a file

<img src="https://raw.githubusercontent.com/BioInfo/vscode-markitdown/main/images/convert.gif" alt="Right-click balance-sheet.pdf in the Explorer and choose Convert to Markdown. The new balance-sheet.md opens." width="100%" />

Right-click a file, several files or a folder in the Explorer and choose **Convert to Markdown**. The new file appears next to the original, with the same name. If that name is taken, it gets a number.

You can also right-click the tab of an open file. From the Command Palette, **MarkItDown: Convert to Markdown** converts the file you're looking at, including a PDF or a notebook. If that isn't a file it can convert, you choose one. If it has unsaved changes, you're asked whether to save first.

## Supported files

| Type | Files | What you get |
|------|-------|--------------|
| PDF | `.pdf` | Text with headings, links and tables |
| Word | `.docx` | Headings, lists, tables and links |
| Excel | `.xlsx` `.xls` | A table for each sheet |
| PowerPoint | `.pptx` | Titles, text, tables and notes, slide by slide |
| Web pages | `.html` `.htm` | Headings, text, links and tables |
| Books | `.epub` | The text of the book |
| Outlook messages | `.msg` | Sender, recipient, subject and text |
| Jupyter notebooks | `.ipynb` | The cells and the text they printed |
| Data | `.csv` `.json` `.xml` | CSV as a table, JSON and XML as they are |
| ZIP archives | `.zip` | Every supported file inside, one after the other |
| Audio | `.mp3` `.wav` `.m4a` | Speech as text, if you turn on [transcription](#privacy) |

## What it can't do yet

<img src="https://raw.githubusercontent.com/BioInfo/vscode-markitdown/main/images/message.png" alt="Message in VS Code: Converted to old-report.md. 3 of 6 pages are scans and have no text (pages 4 to 6)." width="448" />

- **Scans and photos.** The extension can't read text in pictures. It tells you which pages of a PDF are scans. A photo isn't converted. The message shows its size, and the date and camera if the photo has them.
- **Complex tables in PDFs.** Check them against the PDF. If a table comes out wrong, set `markitdown.pdfEngine` to `markitdown` and try again. That [needs Python](#when-you-need-python).
- **Pictures inside documents.** They're left out, and you're told how many. `markitdown.keepDataUris` keeps those from Word, PowerPoint and web pages inside the Markdown.
- **Files with a password.** Save a copy without the password first.
- **Very large workbooks.** From about 35 MB, an Excel file can need more memory than the extension can use. [With Python](#when-you-need-python) it can use more.

The [roadmap](ROADMAP.md) shows what comes next.

## Installation

Search for **MarkItDown** in the Extensions view and install the one by **bioinfo**, or run:

```
code --install-extension bioinfo.markitdown-vscode
```

The download is about 32 MB, and there is nothing to set up. The first file after you open VS Code takes a few seconds longer.

### When you need Python

Most people don't. The extension uses an installed Python for three things:

- speech in audio files (`markitdown.audioTranscription`)
- reading PDFs with markitdown in place of LiteParse (`markitdown.pdfEngine`)
- workbooks that are too large otherwise

For these, install Python 3.10 to 3.14, or [uv](https://docs.astral.sh/uv/getting-started/installation/), which brings its own. For the two settings, the extension sets up the rest with the first file. For large workbooks, run **MarkItDown: Rebuild Environment** once. All files are converted with Python from then on. The setup downloads packages and needs about 400 MB of disk space.

If you used version 0.5 before, the extension keeps the Python environment it has. With Remote SSH, WSL and Codespaces, Python has to be on the remote side.

## Privacy

The extension converts your files on your computer and doesn't track what you do. It goes online only to:

- download Python packages from PyPI, or from the mirror you set, if [you need Python](#when-you-need-python)
- send audio to Google's speech service, only if you turn on `markitdown.audioTranscription`. MP3 and M4A files also need [ffmpeg](https://ffmpeg.org/)

Since 0.5.0 the extension also switches off the tracking in one of its libraries. Versions up to 0.4.2 could send usage data to Microsoft that way. [SECURITY.md](SECURITY.md#what-042-and-earlier-could-send) says what was sent and who it affects.

## Settings

Search for **MarkItDown** in Settings. The default is in brackets.

- `markitdown.openFileOnSuccess` (`true`): open the Markdown file after a single conversion
- `markitdown.overwriteExisting` (`false`): replace the Markdown file from an earlier conversion of the same file. A `report.md` you wrote yourself beside `report.pdf` is replaced too. Files that share a name keep separate results, for example `report.pdf.md` and `report.docx.md`. When off, the new file gets a number.
- `markitdown.outputDirectory` (empty): where to write `.md` files. Empty = next to the source file. A relative path starts at the file's workspace folder. It can also start with `~` for your home folder or with `${workspaceFolder}`. With `overwriteExisting` on, your subfolders are kept there. In a folder with a full path or outside the workspace folder, each workspace folder gets a subfolder with its name, so two projects with the same folder name need different output folders.
- `markitdown.keepDataUris` (`false`): keep embedded pictures as base64 in the Markdown (Word, PowerPoint, HTML)
- `markitdown.audioTranscription` (`false`): transcribe speech in audio files. **Sends the audio to Google's speech service**. Needs Python
- `markitdown.pdfEngine` (`liteparse`): what reads PDFs. Versions up to 0.4.2 used `markitdown`, and some tables come out better with it. `markitdown` needs Python
- `markitdown.pdfHeaders` (`true`): keep headers and footers that repeat on the pages of a PDF
- `markitdown.conversionTimeoutSeconds` (`600`): stop a single conversion after this long
- `markitdown.pythonPath` (empty): convert with this Python. When it's empty, the extension uses Python only if [it has to](#when-you-need-python), and takes the first one on your PATH
- `markitdown.useUv` (`true`): set up Python with uv when it is installed
- `markitdown.pipIndexUrl` (empty): package index or corporate mirror. VS Code's `http.proxy` is passed to the installer too

## How it works

Microsoft's [markitdown](https://github.com/microsoft/markitdown) converts the files. [LiteParse](https://github.com/run-llama/liteparse) reads the PDFs. Both come with the extension, built for WebAssembly, together with a Python of their own ([Pyodide](https://pyodide.org)). They run in a separate process, and a conversion that hangs is stopped after the timeout.

If a setting asks for an installed Python, the extension puts its packages in an environment of its own, so your other Python packages stay as they are. There, markitdown takes over if LiteParse can't read a PDF.

## Troubleshooting

These first three are only about [an installed Python](#when-you-need-python).

**"Python was not found" or "not a supported version"**

- Install [uv](https://docs.astral.sh/uv/getting-started/installation/), or a 64-bit [Python 3.14](https://www.python.org/downloads/release/python-31411/).
- On Macs with an Intel chip or macOS 13, take [Python 3.13](https://www.python.org/downloads/release/python-31317/).
- The newest Python on the front page of python.org can be too new.
- On Alpine Linux and with 32-bit Python this part doesn't work.
- If VS Code still picks the wrong Python, set `markitdown.pythonPath` to the full path of the right one. VS Code can see a different PATH than your terminal.

**"Failed to install markitdown"**: the error says why, and the **MarkItDown** output channel has the full installer output. If the package index can't be reached, set VS Code's `http.proxy`, or point `markitdown.pipIndexUrl` at your company's mirror.

**"Python is installed without the venv module"** (Debian/Ubuntu): run `sudo apt install python3-venv`, or install uv.

**"Conversion failed"**: open the Output panel (`View > Output`, select **MarkItDown**) for the full error. Check that the file opens in its own program and has no password.

**Anything else**: **MarkItDown: Show Environment Info** shows how your files are converted. If that doesn't help, [open an issue](https://github.com/BioInfo/vscode-markitdown/issues/new/choose).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to build and test. If a file converts badly and you can share it, please attach it to an [issue](https://github.com/BioInfo/vscode-markitdown/issues/new/choose). Thanks to everyone who has filed one.

## License

[MIT](LICENSE). This is an independent project, and Microsoft doesn't make or support it.
