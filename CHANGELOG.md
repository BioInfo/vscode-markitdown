# Change Log

All notable changes to the "MarkItDown" extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.0] - 2027-01-02

### Changed
- **MarkItDown works right after installing, and you don't need Python any more.** Files convert offline from the first one on, with nothing to set up. The download is now about 32 MB.
  - If you come from version 0.5, your Python environment stays in use. If it stops working, files convert without it.
  - If you come from 0.4 or older, your files convert without Python from now on.
  - You still need Python for speech in audio files, for `pdfEngine: markitdown` and for very large workbooks. If `pythonPath` is set, that Python is used. VS Code versions before 1.82 need Python too.
- **With `overwriteExisting` on, a conversion no longer replaces another file's result**, or a `report-1.md` you wrote yourself. A `report.md` of your own beside `report.pdf` is still replaced. To keep results apart, some now get another name or folder:
  - `report.pdf` and `report.docx` in one folder become `report.pdf.md` and `report.docx.md`.
  - With `outputDirectory` set, your subfolders are kept there. If that folder is a full path or outside the workspace folder, each workspace folder gets a subfolder with its name. Two projects with the same folder name need different output folders.
  - Results with the old names stay where they are. With `overwriteExisting` off, names and folders don't change.
- **In a workspace with several folders, each folder's own settings now count for its files.** VS Code ignored them before. This includes `audioTranscription`, which sends audio to Google's speech service. Your user and workspace settings still count where a folder has none of its own.

### Fixed
- **In 0.5.0 and 0.5.1, a PDF with more than 1,000 pages was cut off after page 1,000, and no message said so.** It now converts to the last page. If you converted one with either version, convert it again. This includes PDFs inside a ZIP file.
- In 0.5.0 and 0.5.1, words could run together in a PDF with `$$` in its text. If you were told that words came out without spaces, convert that file again.
- **Convert to Markdown** in the Command Palette converts the file you're looking at, including a PDF or a notebook. Before, those opened a file dialog.
- A file with unsaved changes was converted without them. Now you're asked whether to save first.
- When you convert a folder, you're told what was left out: a folder that couldn't be read, a link to a folder, or a selected file of the wrong type. "Show Details" gives the reason for each. A link to a file is now converted. Before, it was skipped and you weren't told.
- Word's lock files (`~$plan.docx`) and the Mac's `._plan.pdf` are skipped. Before, they were reported as damaged.
- You can cancel the search for files in a large folder. Before converting more than 25 files, it tells you how many there are of each type.
- A picture that was left out no longer leaves a dead link. You get its description, such as `[Picture: A red field]`, or `[Picture]` when it has none.
- A `|` in a table from Word, PowerPoint or a web page moved the rest of the row one column over. It now stays in its cell.
- `outputDirectory` can start with `~` or `${workspaceFolder}`. Before, `~/notes` made a folder called `~`.
- A file that can't be converted is refused before the setup starts.
- A Word, PowerPoint or Excel file with the wrong ending still converts, and now you're told what it really is, such as a Word file called `plan.xlsx`.
- On Windows, Cancel could leave an unfinished `.md.tmp` file behind.
- When Python is used, Cancel works in every step of its setup, and several VS Code windows can set it up at the same time.
- A very long `conversionTimeoutSeconds`, such as 9999999, stopped every conversion at once.

## [0.5.1] - 2027-01-01

### Fixed
- **Tables from Excel files could hold wrong values, in every version up to 0.5.0.** Numbers were rounded, so `1234567.891` became `1.234568e+06`. A code such as `02134` could lose its zero. `N/A` and empty cells became `NaN`. If you made Markdown from an important workbook, convert it again.
- A `|` in an Excel cell moved the rest of the row one column over. It now stays in its cell.
- A line break in an Excel cell came out as `\n`. It's now `<br>`.
- An Excel date without a time came out with `00:00:00` added. It's now just the date.
- A `5` above an empty Excel cell stays `5`. Before, it became `5.0`.
- An Excel formula that ended in an error shows `#ERROR`. Before, it was `NaN`.

## [0.5.0] - 2027-01-01

The first conversion after this update sets up a new Python environment, which takes a minute or two. Without a network the old one keeps working.

### Security
- **On Apple-chip Macs and Linux, versions up to 0.4.2 could send a message to Microsoft, and our security page said nothing was sent.** It came from onnxruntime, a library that markitdown loads. It holds details of your system and a hashed ID for your machine. It doesn't include file names or content. This version switches it off. The [security page](SECURITY.md#what-042-and-earlier-could-send) says what was sent and who it affects.
- With `audioTranscription` off, the library that sends audio to Google can no longer be loaded. If a future markitdown changes how transcription works, audio and ZIP files are refused until the extension knows about it. We don't know of any version that sent audio with the setting off.

### PDFs
- PDFs are now read by [LiteParse](https://github.com/run-llama/liteparse), which runs on your computer like markitdown does. In five research papers the old way ran many words together and got half of them right. The new one gets 97%. It also keeps headings and reads columns in order.
- Tables have improved, but you should still check them. In a test on 7 difficult tables with 473 cells, about half of the cells were in the right place, up from a fifth.
- Long PDFs are faster. One with 492 pages takes 5 seconds, down from 26.
- Books are no longer refused for having too many characters. The limit was about 345 pages of plain text.
- If a PDF came out better before, set `markitdown.pdfEngine` to `markitdown`. markitdown also steps in when LiteParse can't read a file.
- New setting `markitdown.pdfHeaders`: turn it off to leave out the headers and footers that repeat on each page.

### Added
- The extension tells you what's missing: scanned pages without text, pictures and charts that were left out, words that ran together, files in a ZIP that couldn't be read.
- Notebooks keep the text that their cells printed.
- CSV files with semicolons or tabs become tables.
- An `.xls` file that is really a web page or a text table is converted as one.

### Fixed
- Accents in CSV, HTML and XML files that aren't saved as UTF-8 came out as other letters. You get a message when the extension has to guess the encoding.
- A picture or a sound without text no longer gives an empty Markdown file with a success message. The extension tells you why there is nothing to write. GIF files no longer end with an error.
- When an update of the Python packages failed, for example with no network, the extension deleted the environment that still worked. A new environment is now built beside the old one and used once it works. Rebuild Environment does the same.
- An environment whose Python was removed or stopped working is rebuilt on the next conversion.
- If Python is missing, the extension now points you to a version that works on your system. It could send you to Python 3.15, which has no packages for markitdown yet.
- Damaged files in a ZIP are named and left out. Before, their raw contents ended up in the Markdown.
- A converted ZIP no longer shows the full path on your computer, only the file name.
- The extension tells you when a file is password-protected.
- On Linux and macOS, a file that would use up the memory is stopped with a message.

## [0.4.2] - 2026-12-30

### Fixed
- With `overwriteExisting` on, converting `report.pdf` and `Report.docx` in one batch on macOS or Windows left only the last result, because the two output names differ only in case. The second one now gets a number.
- When the Python environment disappeared while VS Code was open, folder and multi-file conversions kept failing until a window reload. The next conversion now rebuilds it.
- Show Environment Info reported uv as not found when it was run before the first conversion, even with uv installed.
- Some error messages had two periods in a row.

### Changed
- Shorter README, settings descriptions and security page. The security page now matches how the extension works (it still described the 0.2.0 design).

## [0.4.1] - 2026-11-26

### Fixed
- Setup failed when Python 3.15 was the only Python installed, and was slow when it came first on PATH: onnxruntime, which markitdown needs, has no 3.15 wheels yet. Pythons with known wheels (3.10 to 3.14) are now tried first, and newer ones last.
- With uv, the environment is always built on Python 3.13. uv uses an installed 3.13 or downloads one, so the Python you happen to have no longer matters. A `markitdown.pythonPath` setting is still used as given.
- If the only Python found is newer than onnxruntime supports and uv isn't installed, setup now says so and names the fix: install Python 3.14 or older, or uv.
- The development test script (`npm test`) uses uv when it's on PATH and otherwise picks its Python the same way, so it works on a machine whose `python3` is 3.15 ([#7](https://github.com/BioInfo/vscode-markitdown/issues/7)).

### Changed
- CI also runs with Python 3.15 first on PATH, with and without uv, and a canary job reports when 3.15 wheels become available.

## [0.4.0] - 2026-11-14

### Added
- **uv support.** When uv is installed, the environment builds in seconds, and uv can download Python if none is installed (`markitdown.useUv`).
- **Folder conversion** and a single, cancellable progress bar for batches, with one summary at the end instead of a notification and editor tab per file.
- Convert from the editor tab menu, or from the Command Palette with the file open.
- **Commands:** "MarkItDown: Rebuild Environment" and "MarkItDown: Show Environment Info".
- **Settings:** `outputDirectory`, `keepDataUris`, `audioTranscription`, `conversionTimeoutSeconds`, `useUv`, `pipIndexUrl`. VS Code's `http.proxy` is passed to the installer.
- Setup and conversions can be cancelled. Installer output streams to the MarkItDown output channel.
- End-to-end tests inside VS Code, run in CI on Linux, Windows and macOS.

### Changed
- **Audio transcription is off by default.** It sends audio to Google's speech service; turn it on with `markitdown.audioTranscription`. The docs now say so.
- Existing environments upgrade to the newest markitdown 0.1.x on the next conversion (0.3.x left everyone on whatever was installed first).
- If installing with one Python fails, the next installed Python is tried.

### Fixed
- Right-clicking `.xls`, `.htm`, `.epub`, `.ipynb`, `.msg` or `.m4a` offered a conversion that then failed with "File format not supported" (0.3.3).
- A converter crash (killed by the OS, out of memory) was reported as a successful empty conversion.
- After 100 numbered copies existed, the next conversion overwrote `name.md` even with overwrite off. Two inputs with the same name in one batch could also write the same file.
- Two VS Code windows could build or delete the shared environment at the same time.
- Every failure showed two error notifications, and a path containing words like "python" or "access" swapped the real message for an unrelated one.
- A damaged `.docx`, `.pptx`, `.xlsx`, `.epub`, `.pdf`, `.xls` or `.msg` "converted" into garbage through the plain-text fallback. It is now reported as damaged.
- Timeouts now stop the process and its children (the force-kill never fired before).
- Non-ASCII error messages on Windows, and installs broken by `PIP_USER` or `PYTHONPATH` in the environment.
- Clear message when Debian/Ubuntu Python lacks the venv module.

## [0.3.3] - 2026-11-14

### Fixed
- Setup errors now show their real message. The error handler replaced any message mentioning Python with a generic "Python environment not available", which hid the interpreter list and the network hint added in 0.3.2.
- Python 3.15 and newer work again. 0.3.2 rejected them, but markitdown 0.1.6 and 0.1.7 support any Python from 3.10 up, so pip finds a compatible release.
- Finds Python under versioned names (`python3.12`, `py -3.12` on Windows) when the bare `python3` / `python` on VS Code's PATH is too old.
- A slow first launch of the venv's Python (antivirus scanning it, say) no longer deletes and reinstalls the whole environment.
- Removed the 0.3.2 "rebuild and retry" step after a failed install. It rebuilt the same environment and doubled the wait before showing the same error.

### Added
- `markitdown.pythonPath` setting to choose the interpreter.
- Right-click conversion for `.xls`, `.htm`, `.epub`, `.ipynb`, `.msg` and `.m4a`.
- Unit tests for Python version gating, and CI on Linux, Windows and macOS with Python 3.10 and 3.14.

## [0.3.2] - 2026-11-14

### Fixed
- **"Python environment not available" with a supported Python installed** ([#5](https://github.com/BioInfo/vscode-markitdown/issues/5)). The extension reused its saved virtual environment whenever it started, without checking its Python version. A venv built by an older Python survived extension updates, and pip inside it could not see any installable markitdown. The venv is now rebuilt unless it runs Python 3.10 to 3.14.
- Python discovery now skips interpreters outside 3.10 to 3.14 and tries the next one (`python`, `python3`, `py` on Windows). If none fits, the error names each interpreter found and its version.
- When pip finds no installable markitdown, the extension rebuilds the venv and retries once. If that fails too, the error says to check access to pypi.org (proxy or firewall) and shows the venv's Python version.

### Changed
- README install count updated to 75,000+.

## [0.3.1] - 2026-05-27

Documentation only. No code or behavior changes from 0.3.0.

### Changed
- Rewrote the README: centered header, accurate feature/format descriptions, architecture diagram, and corrected setup notes.
- Replaced the retired shields.io Visual Studio Marketplace badges (version/installs/downloads/rating) with `vsmarketplacebadges.dev`, which returns live data. Removed dead links.

## [0.3.0] - 2026-05-27

First public update since 0.1.1. (0.2.0 was prepared but never published to the
Marketplace; its security hardening ships here as part of 0.3.0.)

### Fixed
- **DOCX and other conversions failing for many users.** The extension installed
  an unpinned `markitdown[all]`, which on modern Python (3.13/3.14) silently
  resolved to the ancient `markitdown 0.0.2` (weak DOCX handling, fails on
  documents with embedded graphics) or failed to resolve at all. Now pins
  `markitdown[docx,pptx,xlsx,xls,pdf,outlook,audio-transcription]>=0.1.6,<0.2.0`
  with targeted extras that resolve cleanly on current Python.
- **Reinstall-on-every-conversion.** The post-install health check did
  `import docx` (python-docx), which markitdown does not depend on (it uses
  `mammoth`), so the check always failed and reinstalled markitdown on every
  run. The check now verifies the package via `importlib.metadata` and a real
  `MarkItDown()` smoke test.
- **Converted file did not open** until the success notification timed out;
  it now opens immediately when `openFileOnSuccess` is enabled.
- **Silent empty output** for images with no extractable text now produces a
  clear warning (markitdown does metadata/EXIF, not OCR).

### Added
- First-run setup now shows a progress notification instead of running silently
  for the minutes it can take to create the venv and install markitdown.
- Explorer multi-select: right-clicking several files now converts all of them.
- CLI functional test harness (`npm run test:functional`) that builds a venv and
  converts real fixtures (DOCX-with-image, XLSX, PPTX, PDF, CSV, JSON, XML,
  HTML, image) end-to-end. Real assertions in the unit suite.

### Changed
- Conversion now runs through a shipped `python/markitdown_runner.py` shared by
  the extension and the test harness (single source of truth). Paths are passed
  as process argv (no shell), which removes the injection surface without the
  base64 encoding workaround.
- Documentation corrected: images are metadata/EXIF extraction, not OCR; Python
  3.10+ is required.

## [0.2.0] - 2025-10-21

> Note: prepared but never published to the Marketplace; folded into 0.3.0.

### Security
- **CRITICAL**: Fixed path injection vulnerability in Python conversion script using base64 encoding
- Added process timeout protection (5-minute default with graceful SIGTERM/SIGKILL termination)
- Implemented output size limits (10MB per stream) to prevent out-of-memory crashes
- Added configuration type validation with safe defaults

### Added
- Virtual environment corruption detection and automatic recovery
- Batch conversion with aggregate error reporting and detailed failure summaries
- Output channel automatic cleanup (10,000 line limit) to prevent memory leaks
- Comprehensive unit test suite for core components
- Bounded filename collision resolution (100 attempt limit with clear error messages)
- SECURITY.md documenting all security measures and best practices
- Enhanced error messages with actionable suggestions

### Changed
- Converted all file system operations to async/await for better performance and responsiveness
- Fixed initialization race condition with proper promise-based synchronization
- Improved batch conversion to continue processing all files even when individual conversions fail
- Enhanced error categorization with more specific user notifications
- Virtual environment integrity now verified on every startup with automatic repair

### Fixed
- Race condition where commands could execute before extension fully initialized
- Unbounded collision loop when resolving duplicate filenames (could iterate thousands of times)
- Memory leak in output channel due to unbounded log growth
- Synchronous file operations blocking VS Code event loop
- Missing aggregate error handling in batch file conversions
- Corrupted virtual environments causing silent failures

### Performance
- Async file operations significantly improve UI responsiveness
- Reduced event loop blocking during file validation
- Better memory management with automatic cleanup mechanisms

## [0.1.1] - 2025-08-22

### Fixed
- **Critical Dependency Issue**: Fixed conversion failures for PDF, DOCX, PPTX, and XLSX files
- Now installs `markitdown[all]` to include all optional dependencies (docx, openpyxl, PIL, etc.)
- Added comprehensive dependency verification during Python environment setup
- Improved error messages for missing dependencies

### Changed
- Enhanced Python environment manager with better dependency checking
- Updated installation process to ensure all file formats are supported out of the box
- Improved first-time setup experience with clearer progress indication

### Technical
- Modified `ensureMarkitdownInstalled()` to use `pip install markitdown[all]`
- Added dependency verification for docx, openpyxl, and PIL packages
- Enhanced error handling for dependency-related issues

## [0.1.0] - 2025-08-22

### Added
- **Initial Release**: Complete VS Code extension for converting various file formats to Markdown
- **File Format Support**:
  - Documents: PDF (.pdf), Microsoft Word (.docx)
  - Presentations: Microsoft PowerPoint (.pptx)
  - Spreadsheets: Microsoft Excel (.xlsx)
  - Web & Data: HTML (.html), CSV (.csv), JSON (.json), XML (.xml)
  - Images: PNG, JPG, JPEG, GIF with OCR text extraction
  - Audio: MP3, WAV with speech transcription
  - Archives: ZIP files with recursive conversion
- **User Interface**:
  - Command Palette integration: "MarkItDown: Convert File to Markdown"
  - File Explorer context menu: "Convert to Markdown"
  - Support for single and multiple file selection
- **Smart Features**:
  - Progress notifications for long-running conversions
  - Automatic collision detection with numbered file suffixes
  - Configurable auto-open behavior for converted files
  - Configurable overwrite vs. suffix behavior
- **Architecture**:
  - Two-process design with TypeScript frontend and Python backend
  - Automatic Python virtual environment management
  - Secure subprocess execution with proper error handling
  - Comprehensive logging to dedicated output channel
- **Configuration Options**:
  - `markitdown.openFileOnSuccess`: Auto-open converted files (default: true)
  - `markitdown.overwriteExisting`: Overwrite existing files vs. create numbered variants (default: false)
- **Error Handling**:
  - Categorized error types with actionable user guidance
  - Detailed logging for troubleshooting
  - User-friendly notifications with suggested solutions
- **Documentation**:
  - Comprehensive README with usage instructions
  - MIT License for open source distribution
  - Complete development documentation and PRD

### Technical Details
- **Minimum Requirements**: VS Code 1.74.0+, Python 3.7+
- **Dependencies**: Automatic installation of markitdown library with all optional dependencies
- **Security**: Isolated Python execution environment with path validation
- **Performance**: Non-blocking operations with progress reporting
- **Cross-platform**: Support for macOS, Windows, and Linux

### Known Issues
- First-time setup may take 2-3 minutes while downloading and installing Python dependencies
- Large files (>50MB) may take significant time to process
- Some PDF files with complex layouts may not convert perfectly
- Audio transcription quality depends on audio clarity and language
