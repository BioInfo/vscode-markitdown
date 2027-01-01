# Contributing

Bug reports, test files, fixes and documentation are all welcome. The [roadmap](ROADMAP.md) shows what's planned.

## Report a problem

[Open an issue](https://github.com/BioInfo/vscode-markitdown/issues/new/choose) with the output of **MarkItDown: Show Environment Info** and the error from the **MarkItDown** output channel. Both can contain folder names from your computer, so read them before you paste.

A small file that shows the problem helps the most. Issues are public, so don't attach anything private.

For a security problem, use the private form linked in [SECURITY.md](SECURITY.md).

## Build and test

You need Node.js 20 or newer, and Python 3.10 to 3.14.

```bash
git clone https://github.com/BioInfo/vscode-markitdown.git
cd vscode-markitdown
npm ci
npm test
npm run test:vscode
```

| Command | What it does |
|---|---|
| `npm run compile` | Compiles the TypeScript into `out/` |
| `npm run lint` | Runs ESLint |
| `npm run test:unit` | Tests that need neither VS Code nor Python |
| `npm run test:functional` | Builds a Python environment in `.test-venv` and converts the files in `test-files/fixtures/` |
| `npm test` | All of the above |
| `npm run test:vscode` | Downloads VS Code and runs the extension in it. On Linux without a display, put `xvfb-run -a` in front |

The first run downloads the Python packages, which takes a few minutes. To try the extension by hand, open the folder in VS Code and press `F5`.

## Where the code is

| Path | What it does |
|---|---|
| `src/extension.ts` | The commands, folders and batches |
| `src/conversion/` | Converts one file, picks the output name, reports the result |
| `src/python/environmentManager.ts` | Finds Python or uv, builds and updates the environment |
| `src/python/process.ts` | Runs child processes with timeouts and cancellation |
| `src/config/configurationManager.ts` | Reads the settings |
| `src/formats.ts` | The list of file types. The menus in `package.json` repeat it, and a test compares the two |
| `src/utils/` | Sorts errors and shows the messages |
| `python/` | Calls markitdown. The tests use the same files |
| `scripts/` | The tests that run without VS Code |

## Pull requests

- For anything bigger than a small fix, open an issue first so we can agree on it.
- Keep a pull request to one change. Leave the formatting of other lines alone.
- Add a test that fails without your change.
- A new file type needs a test file that converts. Use a file you made yourself or one that's free to share, and write its source in `test-files/fixtures/SOURCES.md`.
- New dependencies need a reason in the pull request.
- Files stay on the user's computer. A feature that sends anything out has to be off by default and say so in its setting.

I develop in a private copy of this repository and publish each release here. Your change goes into that copy with your name on the commit, and your pull request is closed with a link to the release that has it.

By contributing you agree that your work is released under the [MIT license](LICENSE).
