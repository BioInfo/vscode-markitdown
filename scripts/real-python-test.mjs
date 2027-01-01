// With a real Python and real pip: an environment whose Python is on no PATH is updated, the old one goes, and the new
// one still converts. unit-test.mjs cannot see this, because the stand-in's `-m venv` copies where Python links.
// Python 3.10 matters: it links a new environment to the one it was made from, later versions to the Python behind it.
// Run by functional-test.mjs. Prints "ok", or "not tried" where there is no Python 3.10.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const find = spawnSync('python3.10', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' });
const python = find.status === 0 ? find.stdout.trim()
    : spawnSync('uv', ['python', 'find', '--managed-python', '3.10'], { encoding: 'utf8' }).stdout?.trim();
if (process.platform === 'win32' || !python) {
    console.log('not tried: no Python 3.10 here');
    process.exit(0);
}

const settings = { useUv: false };
const log = [];
const vscode = {
    window: {
        createOutputChannel: () => ({ append: s => log.push(s), appendLine: s => log.push(`${s}\n`), clear() {}, show() {}, dispose() {} }),
        showWarningMessage: async s => { log.push(`WARNING ${s}\n`); },
        showErrorMessage: async s => { log.push(`ERROR ${s}\n`); },
    },
    workspace: { getConfiguration: () => ({ get: (key, fallback) => settings[key] ?? fallback }) },
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };
const require = createRequire(import.meta.url);
const { PythonEnvironmentManager } = require('../out/python/environmentManager.js');
const { ErrorHandler } = require('../out/utils/errorHandler.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markitdown-real-'));
const old = path.join(dir, 'markitdown-venv');
try {
    const made = spawnSync(python, ['-m', 'venv', old], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    fs.writeFileSync(path.join(old, '.markitdown-stamp'), 'an older extension');

    // No other Python: nothing on PATH, and no uv in the home folder.
    process.env.PIP_CACHE_DIR ??= path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Caches/pip' : '.cache/pip');
    Object.assign(process.env, { PATH: path.join(dir, 'empty'), HOME: dir });
    const manager = new PythonEnvironmentManager({ globalStorageUri: { fsPath: dir }, extensionPath: root }, new ErrorHandler());
    await manager.initialize();
    const active = fs.readFileSync(path.join(dir, 'active-environment'), 'utf8');
    assert.notEqual(active, path.basename(old));

    fs.renameSync(old, path.join(dir, 'gone'));
    const input = path.join(dir, 'a.csv');
    fs.writeFileSync(input, 'town,count\nOslo,3\n');
    await manager.convertFile(input, path.join(dir, 'a.md'), { timeoutMs: 60000 });
    assert.match(fs.readFileSync(path.join(dir, 'a.md'), 'utf8'), /\| Oslo \| 3 \|/);
    console.log('ok');
} catch (error) {
    console.error(`${log.join('').slice(-1500)}\n${error.message.split('\n')[0]}`);
    process.exitCode = 1;
} finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
