// MD-24: what we bring along converts as an installed Python does. functional-test.mjs runs this: engine-test.mjs <python> <folder>
// Needs engine/parts (npm run engine) and the compiled extension.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { OwnProcess } = require('../out/python/ownProcess.js');
const { BuiltIn } = require('../out/python/builtIn.js');
const { Converter } = require('../out/conversion/way.js');
const [, , python, work] = process.argv;
const fixtures = path.join(root, 'test-files', 'fixtures'), pdfs = path.join(root, 'test-files', 'pdf');
const files = fs.mkdtempSync(path.join(work, 'engine-'));
const wrong = [];
const check = (ok, what) => { if (!ok) { wrong.push(what); } console.log((ok ? 'ok    ' : 'WRONG ') + what); };
const MB = 1024 * 1024;
const pause = ms => new Promise(done => setTimeout(done, ms));
const start = (memory, restartAboveBytes = 4000 * MB) => new OwnProcess({
    entry: path.join(root, 'engine', 'main.mjs'), env: { MARKITDOWN_MEMORY: String(memory) }, idleMs: 60000, restartAboveBytes });

let count = 0;
const target = () => path.join(files, `${count += 1}.md`);
const result = text => JSON.parse(/^RESULT:(.*)$/m.exec(text)?.[1] ?? '{"error": "no RESULT line"}');
const read = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

/** The same file through an installed Python and through ours: text, warnings and refusals must be the same. */
async function same(own, file, what = path.basename(file), ...flags) {
    const a = target(), b = target();
    const theirs = spawnSync(python, ['-I', '-X', 'utf8', path.join(root, 'python', 'markitdown_runner.py'), 'convert', '--no-clobber', ...flags, file, a], { encoding: 'utf8' });
    const ours = await own.run(['convert', '--no-clobber', ...flags, file, b], { timeoutMs: 120000 });
    const [x, y] = [result(theirs.stdout), result(ours.stdout)];
    const ok = read(a) === read(b) && JSON.stringify(x) === JSON.stringify(y) && theirs.status === ours.exitCode;
    check(ok, `${what}: as with an installed Python${ok ? '' : `\n  Python ${theirs.status} ${JSON.stringify(x).slice(0, 300)}\n  ours   ${ours.exitCode} ${JSON.stringify(y).slice(0, 300)} ${ours.stderr.slice(-600)}`}`);
    return y;
}

const own = start(3000 * MB);
try {
    for (const name of fs.readdirSync(fixtures).filter(f => f !== 'SOURCES.md' && !f.startsWith('.')).sort()) { await same(own, path.join(fixtures, name)); }
    for (const name of fs.readdirSync(pdfs).filter(f => f.endsWith('.pdf')).sort()) { await same(own, path.join(pdfs, name)); }
    await same(own, path.join(fixtures, 'field-report.pdf'), 'a PDF without headers', '--pdf-drop-headers');
    await same(own, path.join(fixtures, 'with_image.docx'), 'pictures kept', '--keep-data-uris');

    const zip = path.join(files, 'mixed.zip');
    execFileSync(python, ['-c', 'import os, sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], "w") as z:\n    for f in sys.argv[2:]: z.write(f, os.path.basename(f))',
        zip, ...['sheet.xlsx', 'sales.xls', 'field-report.pdf', 'plain.docx'].map(f => path.join(fixtures, f))]);
    const fresh = start(3000 * MB); // pandas is not loaded there yet
    try { await same(fresh, zip, 'a workbook, an old .xls and a PDF inside a ZIP'); } finally { fresh.dispose(); }

    // Files under a wrong name, or without a type inside a ZIP: an installed markitdown asks magika, which we don't have.
    const names = path.join(files, 'names');
    fs.mkdirSync(names);
    for (const [from, to] of [['plain.docx', 'word.xlsx'], ['sheet.xlsx', 'sheet.docx'], ['deck.pptx', 'deck.docx'], ['sheet.xlsx', 'new.xls'], ['page.html', 'page.xls'],
        ['data.csv', 'table.xls'], ['page.html', 'page.docx'], ['bundle.zip', 'zip.docx'], ['pic.png', 'pic.jpg'], ['data.csv', 'table.json'], ['plain.docx', 'word.pdf'], ['sales.xls', 'old.xlsx']]) {
        fs.copyFileSync(path.join(fixtures, from), path.join(names, to));
        await same(own, path.join(names, to), `${from} named ${to}`);
    }
    const nameless = path.join(files, 'nameless.zip');
    execFileSync(python, ['-c', `import os, sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    for f in sys.argv[2:]: z.write(f, os.path.splitext(os.path.basename(f))[0])
    z.writestr("README", "One, two; three.")
    z.writestr("main.rs", "fn main() {}")
    z.writestr("run.sh", "echo river")
    z.writestr("noise.dat", bytes(range(256)) * 20)`,
        nameless, ...['plain.docx', 'sheet.xlsx', 'deck.pptx', 'sales.xls', 'outlook.msg', 'field-report.pdf', 'page.html'].map(f => path.join(fixtures, f))]);
    await same(own, nameless, 'files without a type inside a ZIP');

    const odd = path.join(files, "odd # % ' ñ");
    fs.mkdirSync(odd);
    fs.copyFileSync(path.join(fixtures, 'plain.docx'), path.join(odd, 'a%20b & c.docx'));
    await same(own, path.join(odd, 'a%20b & c.docx'), 'odd letters in the path');
    if (process.platform !== 'win32') {
        fs.symlinkSync(path.join(fixtures, 'field-report.pdf'), path.join(files, 'link.pdf'));
        await same(own, path.join(files, 'link.pdf'), 'a link');
    }
    const damaged = path.join(files, 'damaged.pdf');
    fs.writeFileSync(damaged, fs.readFileSync(path.join(fixtures, 'field-report.pdf')).subarray(0, 9000));
    await same(own, damaged, 'a damaged PDF');
    const gone = await own.run(['convert', path.join(files, 'not-there.docx'), target()], { timeoutMs: 60000 });
    check(gone.exitCode === 1 && result(gone.stdout).ok === false, 'a file that is not there is an answer, not the end of the process');
} finally {
    own.dispose();
}

// Nothing but the result may appear beside it, and nothing that is there may change.
{
    const folder = path.join(files, 'mine'), papers = path.join(files, 'papers.zip');
    fs.mkdirSync(folder);
    execFileSync(python, ['-c', 'import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], "w") as z:\n    for n in (1, 2): z.write(sys.argv[2], f"{n}/paper.pdf")\n    z.write(sys.argv[3], "locked.pdf")',
        papers, path.join(fixtures, 'field-report.pdf'), path.join(pdfs, 'locked.pdf')]);
    const mine = ['part.pdf', 'part.zip', 'paper.pdf', 'member0.pdf', 'papers.pdf', 'tmp.pdf'];
    for (const name of mine) { fs.writeFileSync(path.join(folder, name), `my own ${name}`); }
    const all = () => fs.readdirSync(folder).sort().map(name => `${name}: ${fs.readFileSync(path.join(folder, name), 'utf8').slice(0, 30)}`);
    const before = all();
    const big = path.join(files, 'big.csv');
    fs.writeFileSync(big, 'a,b\n' + Array.from({ length: 30000 }, (_, n) => `${n},river ${n}`).join('\n'));
    const quiet = start(3000 * MB);
    try {
        const done = await quiet.run(['convert', papers, path.join(folder, 'papers.md')], { timeoutMs: 60000 });
        check(result(done.stdout).ok && (read(path.join(folder, 'papers.md')) ?? '').split('Field Report').length > 2, 'both PDFs of a ZIP convert');
        fs.rmSync(path.join(folder, 'papers.md'), { force: true });
        check(all().join() === before.join(), `a ZIP with PDFs leaves the folder as it was: ${all().filter(x => !before.includes(x))}`);
        await quiet.run(['convert', path.join(pdfs, 'locked.pdf'), path.join(folder, 'locked.md')], { timeoutMs: 60000 });
        check(all().join() === before.join(), 'so does a refusal');
        // As the extension does it: a killed process can't remove its unfinished file, the Converter does. Cancel comes when that file appears.
        const builtIn = new BuiltIn(root, () => undefined);
        try {
            const way = new Converter({ builtIn, python: { hasEnvironment: async () => false }, setUp: async () => undefined, pythonPath: () => '', log: () => undefined });
            const cancel = async (file, name, when) => {
                let press, over = false;
                const token = { isCancellationRequested: false, onCancellationRequested: f => { press = f; return { dispose() {} }; } };
                const look = () => {
                    if (over) { return; }
                    if (!when()) { setImmediate(look); return; }
                    token.isCancellationRequested = true;
                    press();
                };
                look();
                const answer = await way.convertFile(file, path.join(folder, name), { timeoutMs: 60000, token }).then(() => 'converted', error => error.name);
                over = true;
                return answer;
            };
            await way.convertFile(papers, path.join(folder, 'papers.md'), { timeoutMs: 60000 }); // so that the process is up
            fs.rmSync(path.join(folder, 'papers.md'));
            const soon = Date.now() + 60;
            await cancel(papers, 'papers.md', () => Date.now() > soon);
            fs.rmSync(path.join(folder, 'papers.md'), { force: true });
            check(all().join() === before.join(), `so does Cancel in a ZIP: ${all().filter(x => !before.includes(x))}`);
            const answer = await cancel(big, 'big.md', () => fs.readdirSync(folder).some(name => name.startsWith('.markitdown-')));
            check(answer === 'ProcessCancelledError', `Cancel while the result is written: ${answer}`);
            // Cancel can come just after the result got its name. Then it is there to its last line, never cut off.
            const late = read(path.join(folder, 'big.md'));
            check(late === null || late.includes('| 29999 | river 29999 |'), 'a result that was quicker than Cancel is whole');
            fs.rmSync(path.join(folder, 'big.md'), { force: true });
        } finally {
            builtIn.dispose();
        }
        check(all().join() === before.join(), `so does Cancel while it is written: ${all().filter(x => !before.includes(x))}`);
    } finally {
        quiet.dispose();
    }
}

// The PDF reader itself can't start: an answer at once, and everything else still converts.
for (const [what, harm] of [['a cut-off module', file => fs.truncateSync(file, 100000)], ['no module', file => fs.rmSync(file)]]) {
    const copy = path.join(files, `broken-${what.replaceAll(' ', '-')}`);
    for (const name of ['engine', 'python']) { fs.cpSync(path.join(root, name), path.join(copy, name), { recursive: true, filter: from => !from.includes('__pycache__') }); }
    harm(path.join(copy, 'engine', 'parts', 'liteparse', what === 'no module' ? 'liteparse_wasm.mjs' : 'liteparse_wasm_bg.wasm'));
    const lame = new OwnProcess({ entry: path.join(copy, 'engine', 'main.mjs'), env: { MARKITDOWN_MEMORY: String(3000 * MB) }, idleMs: 60000, restartAboveBytes: 4000 * MB });
    try {
        const no = await lame.run(['convert', path.join(fixtures, 'field-report.pdf'), target()], { timeoutMs: 20000 }).catch(error => ({ stdout: '', stderr: String(error) }));
        check(result(no.stdout).ok === false, `${what} in the PDF reader is an answer: ${JSON.stringify(result(no.stdout)).slice(0, 200)} ${result(no.stdout).ok === undefined ? no.stderr.slice(-200) : ''}`);
        const word = await lame.run(['convert', path.join(fixtures, 'plain.docx'), target()], { timeoutMs: 60000 });
        check(result(word.stdout).ok === true, `and a Word file converts (${what})`);
    } finally {
        lame.dispose();
        fs.rmSync(copy, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}

// A result never replaces a file that is there, and with overwrite on it does.
{
    const taken = target(), word = path.join(fixtures, 'plain.docx');
    fs.writeFileSync(taken, 'mine');
    const careful = start(3000 * MB);
    try {
        const no = await careful.run(['convert', '--no-clobber', '--part=.own.tmp', word, taken], { timeoutMs: 60000 });
        check(result(no.stdout).error_type === 'exists' && read(taken) === 'mine', `a name that is taken is refused: ${JSON.stringify(result(no.stdout))}`);
        await careful.run(['convert', '--part=.own.tmp', word, taken], { timeoutMs: 60000 });
        check(result(no.stdout).error?.includes(path.basename(path.dirname(taken))) && !result(no.stdout).error.includes('/out/'), 'and the message has the name of the real folder');
        check((read(taken) ?? '').includes('Plain Doc'), 'with overwrite on the file is replaced');
        check(!fs.existsSync(path.join(path.dirname(taken), '.own.tmp')), 'no unfinished file stays');
        if (process.platform !== 'win32' && process.getuid() !== 0) {
            const closed = path.join(files, 'closed.docx');
            fs.copyFileSync(word, closed);
            fs.chmodSync(closed, 0);
            const said = result((await careful.run(['convert', closed, target()], { timeoutMs: 60000 })).stdout).error;
            check(said?.includes(closed), `a file we may not read: ${said}`);
        }
    } finally {
        careful.dispose();
    }
}

// A PDF that our own code stumbles over: an installed Python has markitdown to fall back on, we have not, and say so in plain words.
{
    const copy = path.join(files, 'stumbles');
    for (const name of ['engine', 'python']) { fs.cpSync(path.join(root, name), path.join(copy, name), { recursive: true, filter: from => !from.includes('__pycache__') }); }
    fs.appendFileSync(path.join(copy, 'python', 'pdf_engine.py'), '\n\ndef convert(*args, **kw):\n    raise IndexError("ours")\n');
    const lame = new OwnProcess({ entry: path.join(copy, 'engine', 'main.mjs'), env: { MARKITDOWN_MEMORY: String(3000 * MB) }, idleMs: 60000, restartAboveBytes: 4000 * MB });
    try {
        const said = result((await lame.run(['convert', path.join(fixtures, 'field-report.pdf'), target()], { timeoutMs: 60000 })).stdout);
        check(said.error_type === 'error' && /^This PDF could not be read\. \(IndexError: ours\)$/.test(said.error), `a PDF we stumble over: ${JSON.stringify(said)}`);
    } finally {
        lame.dispose();
        fs.rmSync(copy, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}

// A limit for the memory: a clear answer, and the next file converts.
const big = path.join(files, 'big.xlsx'), long = path.join(files, 'long.pdf');
execFileSync(python, ['-c', `import sys, openpyxl
b = openpyxl.Workbook(write_only=True); s = b.create_sheet()
for r in range(20000): s.append([r, r * 1.5, "river stone window paper", r % 7, "market garden"] * 2)
b.save(sys.argv[1])`, big]);
const small = start(200 * MB);
try {
    const much = await small.run(['convert', big, target()], { timeoutMs: 120000 });
    check(result(much.stdout).error_type === 'memory', `a workbook over the limit says so: ${JSON.stringify(result(much.stdout))}`);
    check((await small.run(['convert', path.join(fixtures, 'sheet.xlsx'), target()], { timeoutMs: 60000 })).exitCode === 0, 'the next workbook converts');
} finally {
    small.dispose();
}
// LiteParse takes its memory itself, past the limit for Python, so it has one of its own. Here 400 full pages are too many.
execFileSync(python, ['-c', `import sys, pypdfium2 as p, pypdfium2.raw as r, ctypes
doc = p.PdfDocument.new()
for n in range(400):
    page = doc.new_page(612, 792)
    font = r.FPDFText_LoadStandardFont(doc.raw, b"Helvetica")
    for line in range(70):
        item = r.FPDFPageObj_CreateTextObj(doc.raw, font, ctypes.c_float(9))
        text = (f"{n} {line} river stone window paper market garden winter letter " * 2).encode("utf-16-le") + bytes(2)
        r.FPDFText_SetText(item, ctypes.cast(ctypes.c_char_p(text), r.FPDF_WIDESTRING))
        r.FPDFPageObj_Transform(item, 1, 0, 0, 1, 30, 770 - 10.5 * line)
        r.FPDFPage_InsertObject(page.raw, item)
    r.FPDFPage_GenerateContent(page.raw)
doc.save(sys.argv[1])`, long]);
const tight = start(110 * MB);
try {
    const much = await tight.run(['convert', long, target()], { timeoutMs: 120000 });
    check(result(much.stdout).error_type === 'memory', `a PDF over the limit says so: ${JSON.stringify(result(much.stdout)).slice(0, 300)}`);
    check((await tight.run(['convert', path.join(fixtures, 'field-report.pdf'), target()], { timeoutMs: 60000 })).exitCode === 0, 'the next PDF converts');
} finally {
    tight.dispose();
}

// VS Code is gone: nothing may stay, neither while it converts nor while it waits. And with a parent that was gone from the start.
{
    const holder = path.join(files, 'holder.cjs');
    fs.writeFileSync(holder, `const { fork } = require('child_process');
const c = fork(${JSON.stringify(path.join(root, 'engine', 'main.mjs'))}, [], { stdio: 'ignore', env: { ...process.env, MARKITDOWN_MEMORY: '3000000000', MARKITDOWN_PARENT: process.argv[2] === 'gone' ? '999999' : String(process.pid) } });
c.on('message', m => { if (m.ready) { if (process.argv[2] === 'busy') { c.send({ id: 1, args: ['convert', ${JSON.stringify(long)}, ${JSON.stringify(target())}] }); } console.log(c.pid); } });
console.log('start ' + c.pid);`);
    const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
    for (const how of ['idle', 'busy', 'gone']) {
        const held = spawn(process.execPath, [holder, how], { stdio: ['ignore', 'pipe', 'ignore'] });
        let said = '';
        held.stdout.on('data', data => { said += data; });
        for (let i = 0; i < 300 && !(how === 'gone' ? /start \d+\n/ : /^\d+\n/m).test(said); i++) { await pause(100); }
        const pid = Number(/start (\d+)/.exec(said)?.[1]);
        await pause(how === 'busy' ? 1500 : 200);
        if (how !== 'gone') { held.kill('SIGKILL'); }
        let left = 100;
        while (alive(pid) && left > 0) { left -= 1; await pause(100); }
        check(pid > 0 && !alive(pid), `no process stays when VS Code is gone (${how})`);
        held.kill('SIGKILL');
    }
}

// Python compiles again, silently and slowly, when the compiled files are not its own. And a start must not load pandas.
const compiled = path.join(root, 'engine', 'parts', 'python');
const probe = `
import importlib.util, os, sys
bad = [os.path.join(d, f) for d, _, fs in os.walk("/parts") for f in fs
       if f.endswith(".py") or f.endswith(".pyc") and open(os.path.join(d, f), "rb").read(8) != importlib.util.MAGIC_NUMBER + bytes([1, 0, 0, 0])]
sys.path[:0] = ["/engine/python", "/runner", "/parts"]
from start import main
import pandas
code = main(["convert", "/fixtures/plain.docx", "/plain.md"])
early = code != 0 or "pandas._libs" in sys.modules
main(["convert", "/fixtures/sheet.xlsx", "/sheet.md"])
found = "pandas._libs" in sys.modules
[len(bad), early, found]
`;
const { loadPyodide } = await import('../engine/parts/pyodide/pyodide.mjs');
const py = await loadPyodide({ stdout: () => undefined, stderr: () => undefined });
for (const [at, folder] of [['/parts', compiled], ['/engine', path.join(root, 'engine')], ['/runner', path.join(root, 'python')], ['/fixtures', fixtures]]) {
    py.FS.mkdirTree(at);
    py.FS.mount(py.FS.filesystems.NODEFS, { root: folder }, at);
}
const [bad, early, found] = py.runPython(probe).toJs();
check(bad === 0, `every Python file is compiled by the Python we bring, never to be checked again (${bad} are not)`);
check(!early, 'a Word file converts without loading pandas');
check(found, 'and a workbook loads it');
check(!fs.readdirSync(path.join(root, 'engine', 'python')).includes('__pycache__'), 'a conversion writes nothing into the extension');

console.log(wrong.length ? `${wrong.length} wrong` : 'ok');
process.stdout.write('', () => process.exit(wrong.length ? 1 : 0)); // on a Mac and on Windows a pipe is not empty before
