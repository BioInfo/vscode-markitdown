# Developer docs

Start with the [main README](../README.md) for what the extension does and how to build and test it, and [SECURITY.md](../SECURITY.md) for how it handles files and processes.

| File | What it is |
|---|---|
| [vscode-extension-howto.md](vscode-extension-howto.md) | How to build, package and publish a VS Code extension, using this one as the example |
| [prd.md](prd.md) | The original plan from August 2025. Parts of it were never built or have changed. |
| [IMPROVEMENTS.md](IMPROVEMENTS.md) | Notes on the 0.2.0 fixes from October 2025. Later versions replaced some of them. |

## Where the code is

| Path | What it does |
|---|---|
| `src/extension.ts` | Registers the commands, expands folders, runs batches |
| `src/conversion/orchestrator.ts` | Converts one file and reports the result |
| `src/conversion/outputPath.ts` | Picks the output name and avoids overwriting |
| `src/python/environmentManager.ts` | Finds Python or uv, builds and upgrades the environment |
| `src/python/process.ts` | Runs child processes with timeouts and cancellation |
| `src/config/configurationManager.ts` | Reads the settings |
| `src/utils/errorCategory.ts`, `errorHandler.ts` | Sorts errors and shows the messages |
| `python/markitdown_runner.py` | Calls markitdown. The tests use the same file. |
