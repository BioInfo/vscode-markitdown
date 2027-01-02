import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import * as vscode from 'vscode';
import { SUPPORTED_EXTENSIONS } from '../../formats';

// End to end in a real VS Code: activate, convert with what the extension brings
// along, check the output. The last test builds a Python environment from scratch
// (uv when installed, else pip), which installs markitdown, so the timeout is long.
suite('End to end', function () {
    this.timeout(20 * 60 * 1000);

    const fixtures = path.resolve(__dirname, '../../../test-files/fixtures');
    let tmp: string;
    // What each test file must give, shared with scripts/functional-test.mjs.
    let EXPECT: Record<string, { knownFailure?: RegExp; nothing?: RegExp }>;
    let check: (name: string, text: string | null) => string | null;

    suiteSetup(async () => {
        // import() in a .ts file compiles to require(), which cannot load an ES module here.
        const load = new Function('url', 'return import(url)');
        const module = path.resolve(__dirname, '../../../scripts/expectations.mjs');
        ({ EXPECT, check } = await load(pathToFileURL(module).href));
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mid-e2e-'));
        await vscode.workspace.getConfiguration('markitdown')
            .update('openFileOnSuccess', false, vscode.ConfigurationTarget.Global);
    });

    test('converts a DOCX through the extension command', async () => {
        const input = path.join(tmp, 'plain.docx');
        fs.copyFileSync(path.join(fixtures, 'plain.docx'), input);
        await vscode.commands.executeCommand('markitdown.convertFile', vscode.Uri.file(input));
        const output = path.join(tmp, 'plain.md');
        assert.ok(fs.existsSync(output), 'plain.md was not written');
        assert.match(fs.readFileSync(output, 'utf-8'), /Plain Doc/);
    });

    test('a second conversion does not overwrite the first', async () => {
        const input = path.join(tmp, 'plain.docx');
        await vscode.commands.executeCommand('markitdown.convertFile', vscode.Uri.file(input));
        assert.ok(fs.existsSync(path.join(tmp, 'plain-1.md')), 'plain-1.md was not written');
        assert.match(fs.readFileSync(path.join(tmp, 'plain-1.md'), 'utf-8'), /Plain Doc/);
    });

    test('batch conversion of a folder writes one file per input', async () => {
        const dir = path.join(tmp, 'batch');
        fs.mkdirSync(dir);
        for (const f of ['sheet.xlsx', 'deck.pptx', 'doc.pdf']) {
            fs.copyFileSync(path.join(fixtures, f), path.join(dir, f));
        }
        await vscode.commands.executeCommand('markitdown.convertFile', vscode.Uri.file(dir));
        for (const f of ['sheet.xlsx', 'deck.pptx', 'doc.pdf']) {
            const output = path.join(dir, `${path.parse(f).name}.md`);
            assert.ok(fs.existsSync(output), `${path.basename(output)} was not written`);
            assert.strictEqual(check(f, fs.readFileSync(output, 'utf-8')), null, f);
        }
    });

    test('a folder with every type and a subfolder gives each file what it should', async () => {
        const dir = path.join(tmp, 'every type');
        const names = Object.keys(EXPECT);
        // Above 25 files the extension asks first, and a test cannot answer.
        assert.ok(names.length <= 25, `${names.length} files: split this folder test`);
        const types = new Set(names.map(f => path.extname(f).slice(1).toLowerCase()));
        assert.deepStrictEqual(SUPPORTED_EXTENSIONS.filter(e => !types.has(e)), [], 'types without a test file');
        const copies = names.map((name, i) => {
            const { name: stem, ext } = path.parse(name);
            // Every other file goes one level down. The type in the name keeps data.csv and data.json apart.
            const folder = i % 2 ? path.join(dir, 'más abajo') : dir;
            fs.mkdirSync(folder, { recursive: true });
            const unique = `${stem}_${ext.slice(1)}`;
            fs.copyFileSync(path.join(fixtures, name), path.join(folder, unique + ext));
            return { name, output: path.join(folder, `${unique}.md`) };
        });

        await vscode.commands.executeCommand('markitdown.convertFile', vscode.Uri.file(dir));

        const wrong = copies.flatMap(({ name, output }) => {
            const problem = check(name, fs.existsSync(output) ? fs.readFileSync(output, 'utf-8') : null);
            return problem ? [`${name}: ${problem}`] : [];
        });
        assert.deepStrictEqual(wrong, []);
    });

    test('the command without a file takes the one in front, also in the picture viewer', async () => {
        // A Word file in the built-in picture viewer: a tab that is no text editor, with a result to look for.
        const input = path.join(tmp, 'in front.docx');
        fs.copyFileSync(path.join(fixtures, 'plain.docx'), input);
        await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(input), 'imagePreview.previewEditor');
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
        assert.ok(tab?.input instanceof vscode.TabInputCustom, `the tab is ${JSON.stringify(tab?.input)}`);
        // A file dialog would never be answered here.
        await Promise.race([vscode.commands.executeCommand('markitdown.convertFile'),
            new Promise((_, reject) => setTimeout(() => reject(new Error('no answer, a dialog may be open')), 120_000))]);
        assert.match(fs.readFileSync(path.join(tmp, 'in front.md'), 'utf-8'), /Plain Doc/);
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    });

    test('with overwrite on, two inputs with the same name in one batch get separate files', async () => {
        const cfg = vscode.workspace.getConfiguration('markitdown');
        await cfg.update('overwriteExisting', true, vscode.ConfigurationTarget.Global);
        try {
            const dir = path.join(tmp, 'same-name');
            fs.mkdirSync(dir);
            fs.copyFileSync(path.join(fixtures, 'doc.pdf'), path.join(dir, 'report.pdf'));
            fs.copyFileSync(path.join(fixtures, 'plain.docx'), path.join(dir, 'report.docx'));
            await vscode.commands.executeCommand('markitdown.convertFile', vscode.Uri.file(dir));
            const texts = ['report.pdf.md', 'report.docx.md'].map(f => {
                assert.ok(fs.existsSync(path.join(dir, f)), `${f} was not written`);
                return fs.readFileSync(path.join(dir, f), 'utf-8');
            }).join('\n');
            assert.match(texts, /Hello from PDF fixture/);
            assert.match(texts, /Plain Doc/);
        } finally {
            await cfg.update('overwriteExisting', undefined, vscode.ConfigurationTarget.Global);
        }
    });

    // Child processes of this VS Code that run our engine.
    const engines = () => execFileSync('ps', ['-Ao', 'pid=,ppid=,command=']).toString().split('\n')
        .filter(line => line.includes(path.join('engine', 'main.mjs')) && Number(line.trim().split(/\s+/)[1]) === process.pid)
        .map(line => Number(line.trim().split(/\s+/)[0]));
    const storage = () => path.resolve(__dirname, '../../../.vscode-test/user-data/User/globalStorage/bioinfo.markitdown-vscode');

    test('no Python environment was made for any of this', () => {
        assert.ok(fs.existsSync(path.resolve(storage(), '../..')), 'the folder of this VS Code is where we look');
        const made = fs.existsSync(storage()) ? fs.readdirSync(storage()) : [];
        assert.deepStrictEqual(made.filter(name => /^(venv-|markitdown-venv|active-environment)/.test(name)), []);
    });

    test('a file converts after the converter was killed', async function () {
        if (process.platform === 'win32') { this.skip(); }
        const [pid] = engines();
        assert.ok(pid, 'one process stays between files');
        process.kill(pid, 'SIGKILL');
        await new Promise(done => setTimeout(done, 500)); // its end has to reach us first
        const input = path.join(tmp, 'after.docx');
        fs.copyFileSync(path.join(fixtures, 'plain.docx'), input);
        await vscode.commands.executeCommand('markitdown.convertFile', vscode.Uri.file(input));
        assert.match(fs.readFileSync(path.join(tmp, 'after.md'), 'utf-8'), /Plain Doc/);
        assert.deepStrictEqual(engines().filter(p => p === pid), []);
    });

    test('with Python on request, files convert with the environment it builds', async () => {
        await vscode.commands.executeCommand('markitdown.rebuildEnvironment');
        assert.ok(fs.existsSync(path.join(storage(), 'active-environment')), 'the environment was not built');
        const before = process.platform === 'win32' ? [] : engines();
        for (const pid of before) { process.kill(pid, 'SIGKILL'); }
        for (const f of ['sheet.xlsx', 'doc.pdf']) {
            const input = path.join(tmp, `python ${f}`);
            fs.copyFileSync(path.join(fixtures, f), input);
            await vscode.commands.executeCommand('markitdown.convertFile', vscode.Uri.file(input));
            assert.strictEqual(check(f, fs.readFileSync(path.join(tmp, `python ${path.parse(f).name}.md`), 'utf-8')), null, f);
        }
        if (process.platform !== 'win32') { assert.deepStrictEqual(engines(), [], 'our own engine was not started again'); }
    });
});
