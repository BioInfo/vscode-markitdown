import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import * as vscode from 'vscode';
import { SUPPORTED_EXTENSIONS } from '../../formats';

// End to end in a real VS Code: activate, build the Python environment from
// scratch (uv when installed, else pip), convert a fixture, check the output.
// Slow on the first run (it installs markitdown), so it has a long timeout.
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

    test('with overwrite on, two inputs with the same name in one batch get separate files', async () => {
        const cfg = vscode.workspace.getConfiguration('markitdown');
        await cfg.update('overwriteExisting', true, vscode.ConfigurationTarget.Global);
        try {
            const dir = path.join(tmp, 'same-name');
            fs.mkdirSync(dir);
            fs.copyFileSync(path.join(fixtures, 'doc.pdf'), path.join(dir, 'report.pdf'));
            fs.copyFileSync(path.join(fixtures, 'plain.docx'), path.join(dir, 'report.docx'));
            await vscode.commands.executeCommand('markitdown.convertFile', vscode.Uri.file(dir));
            const texts = ['report.md', 'report-1.md'].map(f => {
                assert.ok(fs.existsSync(path.join(dir, f)), `${f} was not written`);
                return fs.readFileSync(path.join(dir, f), 'utf-8');
            }).join('\n');
            assert.match(texts, /Hello from PDF fixture/);
            assert.match(texts, /Plain Doc/);
        } finally {
            await cfg.update('overwriteExisting', undefined, vscode.ConfigurationTarget.Global);
        }
    });
});
