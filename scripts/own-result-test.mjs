// MD-16: a conversion never replaces another file's result, nor a Markdown file a person wrote.
// The real orchestrator on a real temporary folder, with stand-ins for VS Code and for Python.
// unit-test.mjs loads this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const settings = {};
let roots = [];
const inside = (root, file) => file.startsWith(root + path.sep);
const folder = root => ({ uri: { scheme: 'file', fsPath: root }, name: path.basename(root), index: roots.indexOf(root) });
const vscode = {
    workspace: {
        getConfiguration: () => ({ get: (key, fallback) => settings[key] ?? fallback }),
        get workspaceFolders() { return roots.length ? roots.map(folder) : undefined; },
        getWorkspaceFolder: uri => {
            const root = roots.filter(r => inside(r, uri.fsPath)).sort((a, b) => b.length - a.length)[0];
            return root && folder(root);
        },
    },
};
// Only while these modules load: environment-test.mjs has its own stand-in.
const load = Module._load;
Module._load = function (request, ...rest) {
    return request === 'vscode' ? vscode : load.call(this, request, ...rest);
};
const { ConversionOrchestrator } = require('../out/conversion/orchestrator.js');
const { ConfigurationManager } = require('../out/config/configurationManager.js');
Module._load = load;
const { ConversionError } = require('../out/utils/errorCategory.js');
const { ownResultPath, claimKey } = require('../out/conversion/outputPath.js');

/** Writes like the runner: the result says which file it came from, and noClobber refuses a taken name. */
let intruder; // a file another program writes between our look at the disk and the write
const python = {
    async convertFile(input, output, { noClobber }) {
        if (intruder) { fs.writeFileSync(intruder, 'by another program'); intruder = undefined; }
        if (noClobber && fs.existsSync(output)) { throw new ConversionError('exists', 'exists'); }
        const text = `from ${input}`;
        fs.writeFileSync(output, text);
        return { chars: text.length, warnings: [], stderr: '' };
    },
};

/** A temporary folder with these files. `run` converts files as one batch, as one command does. */
function place(t, files, { workspace = ['.'], ...chosen } = {}) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markitdown-own-')));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const [name, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), text);
    }
    roots = workspace.map(w => path.join(dir, w));
    for (const key of Object.keys(settings)) { delete settings[key]; }
    Object.assign(settings, { overwriteExisting: true }, chosen);
    if (chosen.outputDirectory?.startsWith('/')) { settings.outputDirectory = path.join(dir, chosen.outputDirectory); }
    const orchestrator = new ConversionOrchestrator(python, new ConfigurationManager(), { log() {} });
    return {
        /** The workspace folders of the next runs: another project in another window. */
        open(...folders) { roots = folders.map(f => path.join(dir, f)); },
        async run(...names) {
            const claimed = new Set();
            for (const name of names) {
                await orchestrator.convertFile({ scheme: 'file', fsPath: path.join(dir, name) }, { quiet: true, claimed });
            }
        },
        /** Every .md in the folder: { 'out/a.md': 'a.pdf' }, or the text itself when no conversion wrote it. */
        results() {
            const found = {};
            for (const name of fs.readdirSync(dir, { recursive: true }).map(String).sort()) {
                if (!name.endsWith('.md')) { continue; }
                const text = fs.readFileSync(path.join(dir, name), 'utf8');
                const source = text.startsWith('from ') ? path.relative(dir, text.slice(5)) : text;
                found[name.split(path.sep).join('/')] = source.split(path.sep).join('/');
            }
            return found;
        },
    };
}

test('own result: a numbered file a person wrote survives two sources of one name', async t => {
    const at = place(t, { 'report.pdf': '', 'report.docx': '', 'report-1.md': 'by hand' });
    await at.run('report.docx', 'report.pdf');
    assert.deepEqual(at.results(), { 'report-1.md': 'by hand', 'report.docx.md': 'report.docx', 'report.pdf.md': 'report.pdf' });
});

test('own result: sources of one name keep their own files over separate runs', async t => {
    const at = place(t, { 'report.pdf': '', 'Report.docx': '', 'report.pdf.html': '' });
    await at.run('report.pdf');
    await at.run('report.pdf.html');
    await at.run('report.pdf');
    const found = at.results();
    assert.equal(found['report.pdf.html.md'], 'report.pdf.html');
    assert.ok(Object.values(found).includes('report.pdf'), JSON.stringify(found));
    assert.equal(Object.keys(found).length, 2, JSON.stringify(found));
});

test('own result: a shared output folder keeps the folders of the sources', async t => {
    // An absolute folder can serve other projects too, so the name of the workspace folder comes first there.
    for (const [outputDirectory, start] of [['md', 'w/md'], ['../md', 'md/w'], ['/w/md', 'w/md/w'], ['/md', 'md/w']]) {
        const at = place(t, { 'w/a/report.pdf': '', 'w/b/report.pdf': '', 'w/top.pdf': '' }, { workspace: ['w'], outputDirectory });
        await at.run('w/a/report.pdf');
        await at.run('w/b/report.pdf', 'w/top.pdf');
        await at.run('w/a/report.pdf');
        assert.deepEqual(at.results(), { [`${start}/a/report.md`]: 'w/a/report.pdf', [`${start}/b/report.md`]: 'w/b/report.pdf',
            [`${start}/top.md`]: 'w/top.pdf' }, outputDirectory);
    }
});

test('own result: two projects in two windows share one output folder without a clash', async t => {
    const at = place(t, { 'one/report.pdf': '', 'two/report.pdf': '' }, { workspace: ['one'], outputDirectory: '/md' });
    await at.run('one/report.pdf');
    at.open('two');
    await at.run('two/report.pdf');
    assert.deepEqual(at.results(), { 'md/one/report.md': 'one/report.pdf', 'md/two/report.md': 'two/report.pdf' });
});

test('own result: an output folder inside one project does not mix it with another', async t => {
    // Both folders in one window, then each in its own.
    for (const windows of [[['a', 'x/two'], ['a', 'x/two']], [['a'], ['x/two']]]) {
        const at = place(t, { 'a/two/report.pdf': '', 'x/two/report.pdf': '' }, { outputDirectory: '/a/md' });
        at.open(...windows[0]);
        await at.run('a/two/report.pdf');
        at.open(...windows[1]);
        await at.run('x/two/report.pdf');
        assert.deepEqual(at.results(), { 'a/md/a/two/report.md': 'a/two/report.pdf', 'a/md/two/report.md': 'x/two/report.pdf' });
    }
});

test('own result: outside a workspace, an absolute output folder never counts as the own one', async t => {
    const at = place(t, { 's/report.pdf': '', 's/t/report.pdf': '' }, { workspace: [], outputDirectory: '/s/t/md' });
    await at.run('s/report.pdf');
    await at.run('s/t/report.pdf');
    assert.deepEqual(at.results(), { 's/t/md/report.md': 's/report.pdf', 's/t/md/report-1.md': 's/t/report.pdf' });
});

test('own result: outside a workspace, a relative output folder replaces the result of the same file', async t => {
    const at = place(t, { 's/report.pdf': '', 's/t/report.pdf': '' }, { workspace: [], outputDirectory: 'md' });
    await at.run('s/report.pdf');
    await at.run('s/t/report.pdf');
    await at.run('s/report.pdf');
    assert.deepEqual(at.results(), { 's/md/report.md': 's/report.pdf', 's/t/md/report.md': 's/t/report.pdf' });
});

test('own result: two workspace folders share one output folder without a clash', async t => {
    const at = place(t, { 'one/report.pdf': '', 'two/report.pdf': '' }, { workspace: ['one', 'two'], outputDirectory: '/out' });
    await at.run('one/report.pdf');
    await at.run('two/report.pdf');
    assert.deepEqual(at.results(), { 'out/one/report.md': 'one/report.pdf', 'out/two/report.md': 'two/report.pdf' });
});

test('own result: where the folder cannot tell the sources apart, the second gets a number', async t => {
    // Two workspace folders with the same name, then files outside any workspace.
    for (const workspace of [['x/docs', 'y/docs'], []]) {
        const at = place(t, { 'x/docs/report.pdf': '', 'y/docs/report.pdf': '' }, { workspace, outputDirectory: '/out' });
        await at.run('x/docs/report.pdf');
        await at.run('y/docs/report.pdf');
        assert.deepEqual(Object.values(at.results()).sort(), ['x/docs/report.pdf', 'y/docs/report.pdf']);
    }
});

test('own result: overwrite on still replaces the result of the same file', async t => {
    const at = place(t, { 'report.pdf': '', 'report.txt': 'not a type we convert', 'report.md': 'an older result' });
    await at.run('report.pdf');
    await at.run('report.pdf');
    assert.deepEqual(at.results(), { 'report.md': 'report.pdf' });
});

test('own result: with overwrite off, names and folders stay as they were', async t => {
    const at = place(t, { 'a/report.pdf': '', 'a/report.docx': '', 'b/report.pdf': '' }, { overwriteExisting: false, outputDirectory: 'out' });
    await at.run('a/report.pdf', 'a/report.docx');
    await at.run('b/report.pdf');
    assert.deepEqual(at.results(), { 'out/report.md': 'a/report.pdf', 'out/report-1.md': 'a/report.docx', 'out/report-2.md': 'b/report.pdf' });
});

test('own result: nothing is replaced when the folder of the source cannot be listed', async t => {
    const at = place(t, { 'report.pdf': '', 'report.md': 'written by hand' });
    t.mock.method(fs.promises, 'readdir', async () => { throw new Error('EACCES'); });
    await at.run('report.pdf');
    assert.deepEqual(at.results(), { 'report.md': 'written by hand', 'report-1.md': 'report.pdf' });
});

test('own result: a numbered name keeps the whole name of the source', async t => {
    const at = place(t, { 'x/plan.v2.pdf': '', 'y/plan.v2.pdf': '', 'x/report.pdf': '', 'x/report.docx': '' }, { workspace: [], outputDirectory: '/out' });
    await at.run('x/plan.v2.pdf', 'y/plan.v2.pdf', 'x/report.pdf', 'x/report.docx');
    assert.deepEqual(at.results(), {
        'out/plan.v2.md': 'x/plan.v2.pdf', 'out/plan.v2-1.md': 'y/plan.v2.pdf', 'out/report.pdf.md': 'x/report.pdf', 'out/report.docx.md': 'x/report.docx',
    });
});

test('own result: a name taken while the file is converted gives the next number', async t => {
    const at = place(t, { 'report.pdf': '', 'report.md': 'written by hand' }, { overwriteExisting: false });
    intruder = path.join(roots[0], 'report-1.md');
    await at.run('report.pdf');
    assert.deepEqual(at.results(), { 'report.md': 'written by hand', 'report-1.md': 'by another program', 'report-2.md': 'report.pdf' });
});

// A Mac finds a file under either way of writing an accent, and mostly in any case; the folder lists the stored name.
const onMac = { skip: process.platform === 'darwin' ? false : 'needs the disk of a Mac' };
const stored = name => name.normalize('NFD');

test('own result: a neighbour counts when its accents are stored another way', onMac, async t => {
    const at = place(t, { [stored('résumé.pdf')]: '', [stored('résumé.docx')]: '' });
    await at.run('résumé.pdf');
    await at.run('résumé.docx');
    assert.deepEqual(Object.values(at.results()).sort(), ['résumé.docx', 'résumé.pdf']);
});

test('own result: a file asked for in other case is not its own neighbour', onMac, async t => {
    const at = place(t, { 'report.pdf': '' });
    if (!fs.existsSync(path.join(roots[0], 'Report.PDF'))) { t.skip('this disk tells case apart'); return; }
    await at.run('report.pdf');
    await at.run('Report.PDF');
    assert.equal(Object.keys(at.results()).length, 1);
});

test('own result: the same rules for names of a Mac, on every system', t => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform');
    t.after(() => Object.defineProperty(process, 'platform', real));
    const name = (file, ...names) => path.basename(ownResultPath({
        inputPath: path.join(path.sep, 'docs', file), setting: '', workspaceRoot: undefined, folders: [], names, folderListed: true, claimed: new Set(),
    }).path);
    Object.defineProperty(process, 'platform', { ...real, value: 'darwin' });
    assert.equal(claimKey(stored('Résumé.md')), claimKey('résumé.md'));
    assert.equal(name('résumé.pdf', stored('résumé.pdf'), stored('résumé.docx')), 'résumé.pdf.md');
    assert.equal(name('résumé.pdf', stored('résumé.pdf')), 'résumé.md');
    assert.equal(name('Report.PDF', 'report.pdf'), 'Report.md');
    assert.equal(name('report.PDF', 'report.pdf', 'report.PDF'), 'report.PDF.md'); // a disk that tells case apart
    // Another open folder that writes to the same place, spelled in other case.
    const app = path.join(path.sep, 'p', 'app');
    const own = () => ownResultPath({
        inputPath: path.join(app, 'r.pdf'), setting: path.join('..', 'md'), workspaceRoot: app, names: ['r.pdf'], folderListed: true, claimed: new Set(),
        folders: [{ root: app, setting: path.join('..', 'md') }, { root: path.join(path.sep, 'q', 'app'), setting: path.join(path.sep, 'P', 'MD') }],
    }).own;
    assert.equal(own(), false);
    Object.defineProperty(process, 'platform', { ...real, value: 'linux' });
    if (path.sep === '/') { assert.equal(own(), true); }
    assert.notEqual(claimKey(stored('résumé.md')), claimKey('résumé.md'));
    assert.equal(name('Report.pdf', 'Report.pdf', 'report.docx'), 'Report.md');
});
