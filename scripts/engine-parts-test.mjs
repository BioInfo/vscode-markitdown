// MD-24: what we bring along is what we chose, compiled for the Python we bring, and the script stops when a part is not in order.
// functional-test.mjs runs this after `npm run engine`. It prints "ok" at the end.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const parts = path.join(root, 'engine', 'parts'), cache = path.join(root, 'node_modules', '.cache', 'engine-wheels');
const wheels = JSON.parse(fs.readFileSync(path.join(root, 'engine', 'wheels.json'), 'utf8'));
const wrong = [];
const check = (ok, what) => { if (!ok) { wrong.push(what); console.log(`WRONG ${what}`); } };

const files = wheels.map(w => decodeURIComponent(path.posix.basename(new URL(w.url).pathname)));
// The parts can have come from another computer, without the wheels they were made of.
if (!files.every(name => fs.existsSync(path.join(cache, name)))) {
    const made = spawnSync(process.execPath, [path.join(root, 'scripts', 'engine-parts.mjs'), '--force'], { encoding: 'utf8' });
    check(made.status === 0, `engine-parts.mjs: ${made.stderr.slice(-300)}`);
}

// Otherwise Python compiles again at every start, and nobody sees why it is slow.
const { loadPyodide } = await import('../engine/parts/pyodide/pyodide.mjs');
const python = await loadPyodide();
for (const [at, folder] of [['/parts', path.join(parts, 'python')], ['/wheels', cache]]) {
    python.FS.mkdirTree(at);
    python.FS.mount(python.FS.filesystems.NODEFS, { root: folder }, at);
}
python.globals.set('NAMES', python.toPy(files));
const [count, bad, missing] = python.runPython(`
import importlib.util, os, zipfile
here = {os.path.relpath(os.path.join(d, f), "/parts") for d, _, fs in os.walk("/parts") for f in fs}
bad, missing = sorted(f for f in here if f.endswith(".py")), []
compiled = {f for f in here if f.endswith(".pyc")}
for name in NAMES:
    with zipfile.ZipFile(f"/wheels/{name}") as wheel:
        for item in wheel.namelist():
            if item.endswith(".py"):
                if item + "c" in compiled:
                    compiled.discard(item + "c")
                    with open(f"/parts/{item}c", "rb") as file:
                        head = file.read(16)
                    if head != importlib.util.MAGIC_NUMBER + bytes([1, 0, 0, 0]) + importlib.util.source_hash(wheel.read(item)):
                        bad.append(item)
                elif not any(part in item for part in ("/tests/", "/test/", ".data/scripts/")):
                    missing.append(item)
[len(here), bad + sorted(compiled), missing]
`).toJs();
check(count > 1000, `the Python parts are there (${count} files)`);
check(bad.length === 0, `compiled by this Python, from these sources: not ${bad.slice(0, 5)}`);
check(missing.join() === 'olefile/olefile2.py', `left out is only what we know: ${missing.slice(0, 5)}`);

const licences = fs.readFileSync(path.join(parts, 'LICENSES.txt'), 'utf8');
for (const name of [...wheels.map(w => w.name), 'pyodide', 'python', 'emscripten', 'liteparse', 'liteparse-rust', 'pdfium']) {
    check(new RegExp(`^${name}( [\\w.]+: .*)?$`, 'm').test(licences), `LICENSES.txt has ${name}`);
}

/** The script on a copy of the tree, with one thing changed. */
function build(change) {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-parts-'));
    fs.cpSync(path.join(root, 'engine'), path.join(copy, 'engine'), { recursive: true, filter: from => path.basename(from) !== 'parts' });
    fs.mkdirSync(path.join(copy, 'scripts'));
    fs.copyFileSync(path.join(root, 'scripts', 'engine-parts.mjs'), path.join(copy, 'scripts', 'engine-parts.mjs'));
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(copy, 'node_modules'), 'junction');
    try {
        change(copy);
        const r = spawnSync(process.execPath, [path.join(copy, 'scripts', 'engine-parts.mjs')], { encoding: 'utf8' });
        return { status: r.status, said: r.stderr.slice(-3000), made: fs.existsSync(path.join(copy, 'engine', 'parts', 'STAMP')) };
    } finally {
        fs.unlinkSync(path.join(copy, 'node_modules'));
        fs.rmSync(copy, { recursive: true, force: true });
    }
}
const list = (copy, change) => {
    const file = path.join(copy, 'engine', 'wheels.json');
    fs.writeFileSync(file, JSON.stringify(change(JSON.parse(fs.readFileSync(file, 'utf8')))));
};
function stops(what, change, says) {
    const r = build(change);
    check(r.status !== 0 && !r.made && says.test(r.said), `${what}: exit ${r.status}, ${r.made ? 'made' : 'nothing made'}, ${r.said.slice(-300)}`);
}

stops('a file that is not the one we know', copy => list(copy, all => [{ ...all.find(w => w.name === 'cobble'), sha256: '0'.repeat(64) }]), /cobble: the file is not the one we know/);
stops('a list of Rust parts for another LiteParse', copy => {
    const file = path.join(copy, 'engine', 'licenses', 'liteparse-rust.txt');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/LiteParse [\d.]+/, 'LiteParse 1.0.0'));
}, /is for another LiteParse/);
stops('a part without a licence text', copy => fs.rmSync(path.join(copy, 'engine', 'licenses', 'cobble.txt')), /No licence text for cobble/);

// A wheel of our own, straight into the folder of files already fetched.
function ownWheel(name, file) {
    python.globals.set('ITEM', file);
    const data = Buffer.from(python.runPython(`
import io
body = io.BytesIO()
with zipfile.ZipFile(body, "w") as z:
    z.writestr(ITEM, "x")
    z.writestr("own-1.dist-info/LICENSE", "free")
body.getvalue()
`).toJs());
    fs.writeFileSync(path.join(cache, `${name}.whl`), data);
    return { name, version: '1', url: `https://example.invalid/${name}.whl`, sha256: crypto.createHash('sha256').update(data).digest('hex') };
}
for (const file of ['own/ocria_rec.bin', 'own/rec_latin.onnx', 'own/TableNet.bin']) {
    const name = `own-${process.pid}`;
    try {
        stops(`a model we may not pass on (${file})`, copy => list(copy, all => [...all.filter(w => w.name === 'cobble'), ownWheel(name, file)]), /may not be passed on/);
    } finally {
        fs.rmSync(path.join(cache, `${name}.whl`), { force: true });
    }
}

const again = spawnSync(process.execPath, [path.join(root, 'scripts', 'engine-parts.mjs')], { encoding: 'utf8' });
check(again.stdout.trim() === 'engine/parts is up to date', `a second run does nothing: ${again.stdout}${again.stderr.slice(-300)}`);
console.log(wrong.length ? `${wrong.length} wrong` : 'ok');
process.stdout.write('', () => process.exit(wrong.length ? 1 : 0)); // on a Mac and on Windows a pipe is not empty before
