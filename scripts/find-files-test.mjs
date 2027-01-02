// MD-17: what a folder run looks at, and what it says about the rest. unit-test.mjs loads this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { summarize, listFiles } = require('../out/conversion/messages.js');
// Loaded inside each test, so that a missing module fails the tests by name.
const search = (...args) => require('../out/conversion/findFiles.js').findFiles(...args);
const windows = process.platform === 'win32';

/** A temporary folder with these files. `find` gives names relative to it, sorted. */
function place(t, names) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markitdown-find-')));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const name of names) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), '');
    }
    const short = p => path.relative(dir, p).split(path.sep).join('/');
    return {
        dir,
        async find(targets, isCancelled = () => false) {
            const found = await search(targets.map(n => path.join(dir, n)), isCancelled);
            return { ...found, files: found.files.map(short).sort(),
                left: Object.fromEntries(found.left.map(l => [short(l.path), l.reason])) };
        },
    };
}

test('find files: a folder gives its supported files, without lock files and tool folders', async t => {
    const at = place(t, ['a.pdf', 'sub/b.DOCX', 'notes.txt', '~$b.docx', 'sub/._a.pdf', 'node_modules/c.json', '.hidden/d.pdf']);
    const found = await at.find(['.']);
    assert.deepEqual(found.files, ['a.pdf', 'sub/b.DOCX']);
    assert.deepEqual(found.left, {});
    assert.equal(found.folder, true);
    assert.equal(found.cancelled, false);
});

test('find files: a folder that cannot be read is named, the rest goes on',
    { skip: windows || process.getuid?.() === 0 }, async t => {
        const at = place(t, ['a.pdf', 'locked/b.pdf']);
        const locked = path.join(at.dir, 'locked');
        fs.chmodSync(locked, 0o000);
        try {
            const found = await at.find(['.']);
            assert.deepEqual(found.files, ['a.pdf']);
            assert.deepEqual(found.left, { locked: 'This folder could not be read.' });
        } finally {
            fs.chmodSync(locked, 0o755);
        }
    });

test('find files: a link to a file counts, a link to a folder or to nothing is named', { skip: windows }, async t => {
    const at = place(t, ['in/a.pdf', 'elsewhere/b.pdf', 'elsewhere/c.txt']);
    const link = (to, name) => fs.symlinkSync(path.join(at.dir, to), path.join(at.dir, 'in', name));
    link('elsewhere/b.pdf', 'b.pdf');
    link('elsewhere/c.txt', 'c.txt');
    link('elsewhere', 'folder');
    link('in', 'loop');
    link('gone.pdf', 'gone.pdf');
    // Tool folders and hidden ones are passed over without a word, as links too.
    link('elsewhere', 'node_modules');
    link('elsewhere', '.shared');
    const found = await at.find(['in']);
    assert.deepEqual(found.files, ['in/a.pdf', 'in/b.pdf']);
    assert.deepEqual(found.left, {
        'in/folder': 'This is a link to a folder. Select that folder itself to convert it.',
        'in/loop': 'This is a link to a folder. Select that folder itself to convert it.',
        'in/gone.pdf': 'This file could not be read.',
    });
});

test('find files: a file selected together with its folder is converted once', async t => {
    const at = place(t, ['d/a.pdf', 'd/b.pdf']);
    assert.deepEqual((await at.find(['d', 'd/a.pdf', 'd'])).files, ['d/a.pdf', 'd/b.pdf']);
});

test('find files: of several selected things, the ones left out are named', async t => {
    const at = place(t, ['a.pdf', 'notes.txt']);
    const found = await at.find(['a.pdf', 'notes.txt', 'gone.pdf']);
    assert.deepEqual(found.files, ['a.pdf']);
    assert.deepEqual(found.left, { 'notes.txt': 'This file type is not supported.', 'gone.pdf': 'This file could not be read.' });
    assert.equal(found.folder, false);
});

test('find files: one selected file is always passed on, so that the conversion can say what is wrong', async t => {
    const at = place(t, ['notes.txt']);
    assert.deepEqual((await at.find(['notes.txt'])).files, ['notes.txt']);
    assert.deepEqual((await at.find(['gone.pdf'])).files, ['gone.pdf']);
});

test('find files: cancel ends the search', async t => {
    const at = place(t, Array.from({ length: 30 }, (_, i) => `f${i}/a.pdf`));
    let asked = 0;
    const found = await at.find(['.'], () => ++asked > 5);
    assert.equal(found.cancelled, true);
    assert.ok(found.files.length < 30, `${found.files.length} files after the cancel`);
});

test('find files: the question says how many of each type, the most first', () => {
    const { question } = require('../out/conversion/messages.js');
    const files = [...Array(3).fill('/x/a.json'), ...Array(20).fill('/x/b.PDF'), ...Array(3).fill('/x/c.docx')];
    assert.equal(question(files), 'Convert 26 files to Markdown? 20 PDF, 3 DOCX, 3 JSON.');
});

test('find files: the summary counts what was left out, and the output channel names it', () => {
    const run = { converted: [{ input: '/x/a.pdf', output: '/x/a.md', warnings: [] }], nothing: [], failed: [], skipped: 0,
        left: [{ path: '/x/locked', reason: 'This folder could not be read.' }] };
    assert.deepEqual(summarize(run), { text: 'MarkItDown: 1 converted, 1 left out', warn: true, details: true });
    assert.equal(listFiles(run), '  /x/a.pdf -> /x/a.md\n  /x/locked -> left out\n    This folder could not be read.');
    assert.equal(summarize({ ...run, left: [] }).text, 'MarkItDown: 1 converted');
});

test('find files: what is left out is named once, also when its folder is selected too',
    { skip: windows || process.getuid?.() === 0 }, async t => {
        const at = place(t, ['a.pdf', 'locked/b.pdf']);
        const locked = path.join(at.dir, 'locked');
        fs.chmodSync(locked, 0o000);
        try {
            const found = await search([at.dir, locked], () => false);
            assert.deepEqual(found.left.map(l => l.path), [locked]);
        } finally {
            fs.chmodSync(locked, 0o755);
        }
    });

test('find files: a pipe is no document, whatever its name', { skip: windows }, async t => {
    const at = place(t, ['a.pdf']);
    execFileSync('mkfifo', [path.join(at.dir, 'wait.pdf')]);
    fs.symlinkSync(path.join(at.dir, 'wait.pdf'), path.join(at.dir, 'link.pdf'));
    assert.deepEqual((await at.find(['.'])).files, ['a.pdf']); // reading a pipe would never end
});

test('find files: the command refuses a file that is not on disk', async t => {
    const at = place(t, ['report.pdf']);
    const said = [], converted = [];
    let command;
    const show = async text => { said.push(text); };
    const vscode = {
        ProgressLocation: {},
        commands: { registerCommand: (name, run) => { if (name === 'markitdown.convertFile') { command = run; } return { dispose() {} }; } },
        Uri: { file: p => ({ scheme: 'file', fsPath: p }) },
        window: {
            createOutputChannel: () => ({ append() {}, appendLine() {}, show() {}, dispose() {} }),
            withProgress: (_options, run) => run({ report() {} }, { isCancellationRequested: false }),
            showInformationMessage: show, showWarningMessage: show, showErrorMessage: show, tabGroups: { activeTabGroup: {} },
        },
        workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }), getWorkspaceFolder: () => undefined, textDocuments: [], notebookDocuments: [] },
    };
    // Fresh copies with this stand-in; the other test files have their own.
    const out = path.join(import.meta.dirname, '..', 'out') + path.sep;
    const clear = () => { for (const name of Object.keys(require.cache)) { if (name.startsWith(out)) { delete require.cache[name]; } } };
    const kept = Object.entries(require.cache).filter(([name]) => name.startsWith(out));
    const load = Module._load;
    t.after(() => { Module._load = load; clear(); for (const [name, module] of kept) { require.cache[name] = module; } });
    clear();
    Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };
    const { PythonEnvironmentManager } = require('../out/python/environmentManager.js');
    PythonEnvironmentManager.prototype.initialize = async () => {};
    PythonEnvironmentManager.prototype.convertFile = async input => { converted.push(input); return { chars: 0, warnings: [], stderr: '' }; };
    require('../out/extension.js').activate({ subscriptions: [], globalStorageUri: vscode.Uri.file(at.dir), extensionPath: at.dir });
    await command({ scheme: 'git', fsPath: path.join(at.dir, 'report.pdf') }); // the old side of a comparison
    assert.deepEqual(converted, []);
    assert.match(said.join(), /files on disk/);
});

test('find files: a cancel at the very end counts', async t => {
    const at = place(t, []);
    let asked = 0;
    assert.equal((await at.find(['.'], () => asked++ > 0)).cancelled, true); // pressed while the empty folder is read
});

test('find files: names that differ only in case are two files where the disk says so', async t => {
    // No disk here has to tell case apart: the folder lists both names, and stat says whether they are one file.
    const at = place(t, ['a.pdf']);
    const real = Object.getOwnPropertyDescriptor(process, 'platform');
    t.after(() => Object.defineProperty(process, 'platform', real));
    Object.defineProperty(process, 'platform', { ...real, value: 'darwin' });
    const entry = name => ({ name, isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false });
    let numbers;
    t.mock.method(fs.promises, 'readdir', async () => [entry('A.pdf'), entry('a.pdf')]);
    t.mock.method(fs.promises, 'stat', async p => {
        const ino = numbers[path.basename(p)];
        return { dev: 1n, ino: ino ?? 9n, isDirectory: () => ino === undefined, isFile: () => ino !== undefined };
    });
    numbers = { 'A.pdf': 1n, 'a.pdf': 2n };
    assert.deepEqual((await at.find(['.'])).files, ['A.pdf', 'a.pdf']);
    assert.deepEqual((await at.find(['A.pdf', '.', 'a.pdf'])).files, ['A.pdf', 'a.pdf']);
    numbers = { 'A.pdf': 1n, 'a.pdf': 1n };
    assert.deepEqual((await at.find(['.'])).files, ['A.pdf']);
    assert.deepEqual((await at.find(['a.pdf', 'A.pdf'])).files, ['a.pdf']);
});
