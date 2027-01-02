// MD-18: the command takes the file in front of the person, with its edits and its settings, and refuses at once.
// The real command from extension.ts on real files, with stand-ins for VS Code and for Python.
// unit-test.mjs loads this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const file = p => ({ scheme: 'file', fsPath: p, path: p, toString: () => `file://${p}` });
let now; // what the window shows in this test, and what happened in it

const inside = (root, p) => p === root || p.startsWith(root + path.sep);
const say = kind => async (text, ...rest) => {
    const options = rest[0] && typeof rest[0] === 'object' ? rest.shift() : {};
    now.said.push({ kind, text, detail: options.detail, modal: !!options.modal, buttons: rest });
    return options.modal ? now.answer : undefined;
};
const vscode = {
    ProgressLocation: { Notification: 15 },
    commands: { registerCommand: (name, run) => { vscode.registered[name] = run; return { dispose() {} }; } },
    registered: {},
    env: {},
    Uri: { file },
    window: {
        createOutputChannel: () => ({ append() {}, appendLine() {}, clear() {}, show() {}, dispose() {} }),
        withProgress: (_options, run) => run({ report() {} }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) }),
        showInformationMessage: say('info'),
        showWarningMessage: say('warning'),
        showErrorMessage: say('error'),
        showOpenDialog: async () => { now.dialogs++; return undefined; },
        get activeTextEditor() { return now.editor; },
        get tabGroups() { const group = { activeTab: now.tab && { input: now.tab } }; return { activeTabGroup: group, all: [group] }; },
    },
    workspace: {
        get workspaceFolders() { return now.roots.map((r, index) => ({ uri: file(r), name: path.basename(r), index })); },
        getWorkspaceFolder: uri => vscode.workspace.workspaceFolders.filter(f => inside(f.uri.fsPath, uri.fsPath)).sort((a, b) => b.uri.fsPath.length - a.uri.fsPath.length)[0],
        getConfiguration: (_section, scope) => {
            const own = scope && vscode.workspace.getWorkspaceFolder(scope.uri ?? scope);
            const values = { ...now.settings, ...(own && now.folderSettings[path.relative(now.dir, own.uri.fsPath).split(path.sep).join('/')]) };
            return { get: (key, fallback) => values[key] ?? fallback };
        },
        onDidChangeConfiguration: () => ({ dispose() {} }),
        get textDocuments() { return now.documents; },
        get notebookDocuments() { return now.notebooks; },
    },
};

// Fresh copies with this stand-in: own-result-test.mjs and environment-test.mjs have their own.
const out = path.join(import.meta.dirname, '..', 'out') + path.sep;
const kept = Object.entries(require.cache).filter(([name]) => name.startsWith(out));
for (const [name] of kept) { delete require.cache[name]; }
const load = Module._load;
Module._load = function (request, ...rest) {
    return request === 'vscode' ? vscode : load.call(this, request, ...rest);
};
const extension = require('../out/extension.js');
const { PythonEnvironmentManager } = require('../out/python/environmentManager.js');
const { BuiltIn } = require('../out/python/builtIn.js');
const { EnvironmentError } = require('../out/utils/errorHandler.js');
Module._load = load;
for (const name of Object.keys(require.cache)) { if (name.startsWith(out)) { delete require.cache[name]; } }
for (const [name, module] of kept) { require.cache[name] = module; }

PythonEnvironmentManager.prototype.initialize = async () => {
    now.setups++;
    if (now.noPython) { throw new EnvironmentError('No Python was found.', 'Install Python.'); }
};
PythonEnvironmentManager.prototype.rebuild = async () => {};
const convert = way => async (input, output, options) => {
    const text = `${fs.readFileSync(input, 'utf8')}${options.keepDataUris ? ' with pictures' : ''}`;
    fs.writeFileSync(output, text);
    now.converted.push(path.relative(now.dir, input).split(path.sep).join('/'));
    now.ways.push(way);
    return { chars: text.length, warnings: [], stderr: '' };
};
PythonEnvironmentManager.prototype.convertFile = convert('python');
BuiltIn.prototype.convertFile = convert('built in');

/** A temporary folder with these files, and a window that shows nothing yet. */
function place(t, files, { roots = ['.'], ...settings } = {}) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markitdown-front-')));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const [name, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), text);
    }
    now = {
        dir, roots: roots.map(r => path.join(dir, r)), settings: { openFileOnSuccess: false, ...settings }, folderSettings: {},
        documents: [], notebooks: [], editor: undefined, tab: undefined, answer: undefined, said: [], dialogs: 0, setups: 0, converted: [], ways: [], noPython: false,
    };
    vscode.registered = {};
    extension.activate({ subscriptions: [], globalStorageUri: file(path.join(dir, '.storage')), extensionPath: dir, extensionUri: file(dir) });
    vscode.registered['markitdown.rebuildEnvironment'](); // forgets the setup of the test before
    const at = name => file(path.join(dir, name));
    return {
        at,
        run: (...names) => vscode.registered['markitdown.convertFile'](names.length ? at(names[0]) : undefined, names.length > 1 ? names.map(at) : undefined),
        /** An open document with edits that are not on disk. */
        edit(name, text, saves = true) {
            const document = { uri: at(name), fileName: at(name).fsPath, isDirty: true, save: async () => {
                if (saves) { fs.writeFileSync(at(name).fsPath, text); document.isDirty = false; }
                return saves;
            } };
            return document;
        },
        results: () => Object.fromEntries(fs.readdirSync(dir, { recursive: true }).map(String).filter(n => n.endsWith('.md')).sort()
            .map(n => [n.split(path.sep).join('/'), fs.readFileSync(path.join(dir, n), 'utf8')])),
        folders: () => fs.readdirSync(dir),
        errors: () => now.said.filter(m => m.kind !== 'info' && !m.modal).map(m => m.text),
        questions: () => now.said.filter(m => m.modal),
    };
}
const SAVE = 'Save and Convert', AS_IS = 'Convert Without Saving';

test('front file: the command takes the file of the active tab', async t => {
    for (const shown of [
        at => ({ viewType: 'pdf.preview', uri: at('report.pdf') }), // a custom editor, as for a PDF or a picture
        at => ({ uri: at('report.pdf') }),
        at => ({ notebookType: 'jupyter-notebook', uri: at('report.pdf') }),
        at => ({ original: { ...at('report.pdf'), scheme: 'git' }, modified: at('report.pdf') }),
    ]) {
        const p = place(t, { 'report.pdf': 'R', 'notes.html': 'N' });
        now.editor = { document: { uri: p.at('notes.html') } }; // a text editor in another group
        now.tab = shown(p.at);
        await p.run();
        assert.deepEqual([now.converted, now.dialogs], [['report.pdf'], 0]);
    }
});

test('front file: anything else in front opens the dialog', async t => {
    for (const shown of [() => undefined, () => ({ viewType: 'markdown.preview' }), at => ({ uri: at('code.ts') }), at => ({ uri: { ...at('report.pdf'), scheme: 'git' } })]) {
        const p = place(t, { 'report.pdf': 'R', 'code.ts': 'C' });
        now.tab = shown(p.at);
        await p.run();
        assert.deepEqual([now.converted, now.dialogs, now.setups], [[], 1, 0]);
    }
});

test('front file: unsaved edits are saved and converted after a yes', async t => {
    const p = place(t, { 'report.html': 'old' });
    now.documents = [p.edit('report.html', 'new')];
    now.answer = SAVE;
    await p.run('report.html');
    assert.deepEqual(p.results(), { 'report.md': 'new' });
    assert.deepEqual(p.questions(), [{ kind: 'warning', text: 'report.html has unsaved changes.', detail: 'MarkItDown converts the file on disk.', modal: true, buttons: [SAVE, AS_IS] }]);
});

test('front file: without saving, the file on disk is converted and the edits stay open', async t => {
    const p = place(t, { 'book.ipynb': 'old' });
    now.notebooks = [p.edit('book.ipynb', 'new')];
    now.answer = AS_IS;
    await p.run('book.ipynb');
    assert.deepEqual(p.results(), { 'book.md': 'old' });
    assert.equal(now.notebooks[0].isDirty, true);
    assert.deepEqual(p.questions().map(q => q.text), ['book.ipynb has unsaved changes.']);
});

test('front file: a closed question or a failed save converts nothing', async t => {
    const p = place(t, { 'report.html': 'old' });
    now.documents = [p.edit('report.html', 'new')];
    await p.run('report.html');
    assert.equal(p.questions().length, 1);
    assert.deepEqual([now.converted, now.setups, p.errors()], [[], 0, []]);
    now.documents = [p.edit('report.html', 'new', false)];
    now.answer = SAVE;
    await p.run('report.html');
    assert.deepEqual([now.converted, now.setups], [[], 0]);
    assert.match(p.errors().join(), /report\.html could not be saved\./);
});

test('front file: several files with unsaved edits are one question', async t => {
    const p = place(t, { 'a.html': 'old a', 'b.csv': 'old b', 'c.json': 'c', 'other.html': 'old' });
    now.documents = [p.edit('a.html', 'new a'), p.edit('b.csv', 'new b'), p.edit('other.html', 'not asked for')];
    now.answer = SAVE;
    await p.run('a.html', 'b.csv', 'c.json');
    assert.deepEqual(p.questions().map(q => q.text), ['2 files have unsaved changes.']);
    assert.deepEqual(p.results(), { 'a.md': 'new a', 'b.md': 'new b', 'c.md': 'c' });
    assert.equal(now.documents[2].isDirty, true);
});

test('front file: ~ and ${workspaceFolder} lead to the right output folder', async t => {
    for (const overwriteExisting of [false, true]) {
        for (const [outputDirectory, wanted] of [['${workspaceFolder}/md', 'one/md/report.md'], ['${workspaceFolder}', 'one/report.md'], ['md', 'one/md/report.md']]) {
            const p = place(t, { 'one/report.pdf': 'R' }, { roots: ['one'], overwriteExisting, outputDirectory });
            await p.run('one/report.pdf');
            assert.deepEqual(p.results(), { [wanted]: 'R' }, `${outputDirectory}, overwrite ${overwriteExisting}`);
        }
        for (const [outputDirectory, folder] of [['~/notes', 'home/notes'], ['~', 'home']]) {
            const p = place(t, { 'one/report.pdf': 'R', 'home/x': '' }, { roots: ['one'], overwriteExisting, outputDirectory });
            t.mock.method(os, 'homedir', () => path.join(now.dir, 'home'));
            await p.run('one/report.pdf');
            assert.deepEqual(p.results(), { [`${folder}/${overwriteExisting ? 'one/' : ''}report.md`]: 'R' }, `${outputDirectory}, overwrite ${overwriteExisting}`);
        }
    }
});

test('front file: a slash too many after ${workspaceFolder} changes nothing', async t => {
    for (const [outputDirectory, wanted] of [['${workspaceFolder}/', 'one/report.md'], ['${workspaceFolder}//md', 'one/md/report.md']]) {
        const p = place(t, { 'one/sub/report.pdf': 'R' }, { roots: ['one'], outputDirectory });
        await p.run('one/sub/report.pdf');
        assert.deepEqual(p.results(), { [wanted]: 'R' }, outputDirectory);
    }
});

test('front file: the document with the edits is saved, not another one with the same path', async t => {
    const p = place(t, { 'report.html': 'old', 'book.ipynb': 'old' });
    const other = (name, scheme) => ({ uri: { ...p.at(name), scheme }, isDirty: scheme !== 'git', save: async () => false });
    // The old side of a comparison, and the cells of a notebook, are documents with the same path.
    now.documents = [other('report.html', 'git'), other('book.ipynb', 'vscode-notebook-cell'), p.edit('report.html', 'new')];
    now.notebooks = [p.edit('book.ipynb', 'new')];
    now.answer = SAVE;
    await p.run('report.html');
    await p.run('book.ipynb');
    assert.deepEqual(p.errors(), []);
    assert.deepEqual(p.results(), { 'book.md': 'new', 'report.md': 'new' });
});

test('front file: an output folder that cannot be filled in is refused, and no folder is made', async t => {
    for (const [outputDirectory, roots, error] of [
        ['${env:HOME}/md', ['.'], /only ~ and \$\{workspaceFolder\} at the start are filled in/],
        ['~/${env:X}', ['.'], /only ~ and \$\{workspaceFolder\} at the start are filled in/],
        ['${workspaceFolder}/${env:X}', ['.'], /only ~ and \$\{workspaceFolder\} at the start are filled in/],
        ['md/${workspaceFolder}', ['.'], /only ~ and \$\{workspaceFolder\} at the start are filled in/],
        ['${workspaceFolder}md', ['.'], /only ~ and \$\{workspaceFolder\} at the start are filled in/],
        ['${workspaceFolder}/md', [], /this file is in no open folder/],
    ]) {
        const p = place(t, { 'report.pdf': 'R' }, { roots, outputDirectory });
        await p.run('report.pdf');
        assert.match(p.errors().join(), error);
        assert.deepEqual(p.folders(), ['report.pdf']);
    }
});

test('front file: each file gets the settings of its own workspace folder', async t => {
    const p = place(t, { 'one/a.html': 'A', 'two/b.html': 'B', 'three/c.html': 'C' }, { roots: ['one', 'two', 'three'], outputDirectory: 'all' });
    now.folderSettings = { one: { outputDirectory: 'md' }, two: { keepDataUris: true } }; // three has none of its own
    await p.run('one/a.html', 'two/b.html', 'three/c.html');
    assert.deepEqual(p.results(), { 'one/md/a.md': 'A', 'three/all/c.md': 'C', 'two/all/b.md': 'B with pictures' });
});

test('front file: folders with different settings never replace each other\'s results', async t => {
    for (const [files, settings] of [
        // Both come to p/md/app, one by a relative and one by a full path.
        [['p/app/r.pdf', 'q/app/r.pdf'], dir => ({ 'p/app': { outputDirectory: '../md' }, 'q/app': { outputDirectory: path.join(dir, 'p/md') } })],
        // Folders with different names: q/x/md/app is app's folder and a subfolder of x.
        [['p/app/r.pdf', 'q/x/app/r.pdf'], dir => ({ 'p/app': { outputDirectory: path.join(dir, 'q/x/md') }, 'q/x': { outputDirectory: 'md' } })],
        // x has no output folder: its results lie beside its files, and app writes there.
        [['p/app/r.pdf', 'q/x/app/r.pdf'], dir => ({ 'p/app': { outputDirectory: path.join(dir, 'q/x') } })],
    ]) {
        for (const order of [files, [...files].reverse()]) {
            const roots = files.map(f => f.startsWith('q/x') ? 'q/x' : path.posix.dirname(f));
            const p = place(t, Object.fromEntries(files.map(f => [f, `from ${f}`])), { roots, overwriteExisting: true });
            now.folderSettings = settings(now.dir);
            await p.run(order[0]);
            await p.run(order[1]);
            assert.deepEqual(Object.values(p.results()).sort(), files.map(f => `from ${f}`).sort(), order.join(', '));
        }
    }
});

test('front file: a setting of another folder that cannot be filled in stops nobody else', async t => {
    const p = place(t, { 'p/app/r.pdf': 'P', 'q/app/r.pdf': 'Q' }, { roots: ['p/app', 'q/app'], overwriteExisting: true });
    now.folderSettings = { 'p/app': { outputDirectory: '../md' }, 'q/app': { outputDirectory: '${env:X}/md' } };
    await p.run('p/app/r.pdf');
    await p.run('p/app/r.pdf');
    assert.deepEqual(p.results(), { 'p/md/app/r.md': 'P' });
});

test('front file: where folders cannot meet, a repeat run adds no file', async t => {
    for (const [roots, outputDirectory, own] of [
        [['one', 'two'], '', { one: { outputDirectory: 'md' } }],
        [['one', 'two'], '/all', {}],
        [['one', 'one/sub'], '.', {}], // one folder inside the other
        [['one', 'one/sub'], '', {}],
        [['one', 'one2'], '../md', {}], // md/one is not above md/one2
    ]) {
        const p = place(t, { 'one/r.pdf': '1', 'two/r.pdf': '2', 'one2/r.pdf': '2', 'one/sub/r.pdf': '3' }, { roots, overwriteExisting: true });
        now.settings.outputDirectory = outputDirectory === '/all' ? path.join(now.dir, 'all') : outputDirectory;
        now.folderSettings = own;
        const names = roots.map(r => `${r}/r.pdf`);
        for (const name of [...names, ...names]) { await p.run(name); }
        assert.equal(Object.keys(p.results()).length, 2, `${roots}, "${outputDirectory}"`);
    }
});

test('front file: a single file that cannot be converted is refused before the setup', async t => {
    const p = place(t, { 'code.ts': 'C', 'report.pdf': 'R' });
    await p.run('code.ts');
    await p.run('missing.pdf');
    await vscode.registered['markitdown.convertFile']({ ...p.at('report.pdf'), scheme: 'git' });
    assert.equal(p.errors().length, 3);
    assert.deepEqual([now.setups, now.converted], [0, []]);
});

test('front file: a file from the menu is converted whatever is in front, without a question', async t => {
    const p = place(t, { 'report.pdf': 'R', 'front.html': 'F' });
    now.tab = { uri: p.at('front.html') };
    now.documents = [p.edit('front.html', 'new')];
    await p.run('report.pdf');
    assert.deepEqual([now.converted, p.questions(), now.setups], [['report.pdf'], [], 0]);
});

test('front file: without a Python a file converts at once, and no setup runs', async t => {
    const p = place(t, { 'a.docx': 'word', 'b/c.pdf': 'pdf' });
    await p.run('a.docx');
    await p.run('b');
    assert.deepEqual([now.converted, now.ways, now.setups], [['a.docx', 'b/c.pdf'], ['built in', 'built in'], 0]);
});

test('front file: a folder with sounds and no Python: one try, and everything else converts', async t => {
    const p = place(t, { 'f/a.mp3': 'x', 'f/b.docx': 'word', 'f/c.wav': 'x', 'f/d.pdf': 'pdf' }, { audioTranscription: true });
    now.noPython = true;
    await p.run('f');
    assert.deepEqual(now.converted, ['f/b.docx', 'f/d.pdf']);
    assert.equal(now.setups, 1, 'the second sound does not start the setup again');
    assert.match(p.errors()[0], /^MarkItDown: 2 converted, 2 failed/);
});

test('front file: a setting that asks for Python for every file stops at the setup, and says which', async t => {
    const p = place(t, { 'f/a.docx': 'word', 'f/b.pdf': 'pdf' }, { pdfEngine: 'markitdown' });
    now.noPython = true;
    await p.run('f');
    assert.deepEqual([now.converted, now.setups], [[], 1]);
    assert.match(p.errors()[0], /^"markitdown\.pdfEngine" is set to markitdown, which needs Python\..*No Python was found\. Install Python\./);
    now.noPython = false;
    await p.run('f');
    assert.deepEqual(now.ways, ['python', 'python'], 'and with a Python it is used');
});
