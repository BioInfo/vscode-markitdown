// Gathers what MarkItDown needs to work without an installed Python, in engine/parts:
//   pyodide/    Python in WebAssembly, from the npm package in package-lock.json
//   liteparse/  the PDF reader in WebAssembly, likewise
//   python/     the packages of engine/wheels.json, each checked against its SHA-256, compiled ahead of time
//   LICENSES.txt  the licence text of every part
// Runs when something changed: node scripts/engine-parts.mjs [--force]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const engine = path.join(root, 'engine'), parts = path.join(engine, 'parts');
const cache = path.join(root, 'node_modules', '.cache', 'engine-wheels');
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

const PYODIDE = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];
const LITEPARSE = ['liteparse_wasm_bg.wasm'];
// Nothing of it runs: commands for a shell, tests, type hints, sources of compiled code, and olefile's version for Python 2.
const LEFT_OUT = /(^|\/)(tests?|__pycache__)\/|(^|\/)olefile2\.py$|\.data\/|\.(pyi|pxd|pyx|h|c|hpp|cpp|a)$/;
// LiteParse can read scans with the OCRia models. Their licence does not allow us to pass them on.
const FORBIDDEN = /ocria|tablenet|\.onnx$|(^|\/)rec_|charset\.json$/i;

const packageDir = name => path.dirname(require.resolve(`${name}/package.json`));
const versionOf = name => JSON.parse(fs.readFileSync(path.join(packageDir(name), 'package.json'), 'utf8')).version;

const wheels = JSON.parse(fs.readFileSync(path.join(engine, 'wheels.json'), 'utf8'));
const licenceFiles = fs.readdirSync(path.join(engine, 'licenses')).sort();
const stamp = sha256(JSON.stringify([
    fs.readFileSync(fileURLToPath(import.meta.url), 'utf8'), wheels, versionOf('pyodide'), versionOf('@llamaindex/liteparse-wasm'),
    licenceFiles.map(name => fs.readFileSync(path.join(engine, 'licenses', name), 'utf8')),
]));
const stampFile = path.join(parts, 'STAMP');

async function wheel({ name, url, sha256: wanted }) {
    const file = path.join(cache, decodeURIComponent(path.posix.basename(new URL(url).pathname)));
    if (!fs.existsSync(file) || sha256(fs.readFileSync(file)) !== wanted) {
        const answer = await fetch(url);
        if (!answer.ok) { throw new Error(`${name}: ${url} answered ${answer.status}`); }
        const data = Buffer.from(await answer.arrayBuffer());
        if (sha256(data) !== wanted) { throw new Error(`${name}: the file is not the one we know (SHA-256 ${sha256(data)}, wanted ${wanted})`); }
        fs.mkdirSync(cache, { recursive: true });
        fs.writeFileSync(file, data);
    }
    return file;
}

function copy(from, names, to) {
    fs.mkdirSync(to, { recursive: true });
    for (const name of names) { fs.copyFileSync(path.join(from, name), path.join(to, name)); }
}

// Pyodide's own Python unpacks and compiles, so the compiled files fit it, and nobody needs a Python to build this.
const UNPACK = `
import io, json, os, py_compile, re, zipfile
left_out = re.compile(LEFT_OUT)
licences = []
for name, version, data in WHEELS:
    data = bytes(data)
    with zipfile.ZipFile(io.BytesIO(data)) as wheel:
        info = f"{name} {version}"
        texts = []
        for item in sorted(wheel.namelist()):
            if item.endswith("/") or left_out.search(item):
                continue
            body = wheel.read(item)
            inside = item.partition(".dist-info/")
            if inside[1]:
                if re.match(r"(licenses/)?.*(licen[cs]e|copying|notice|authors)[^/]*$", inside[2], re.I):
                    texts.append((inside[2], body.decode("utf-8", "replace")))
                if inside[2] != "METADATA":
                    continue
            target = os.path.join("/out", item)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with open(target, "wb") as file:
                file.write(body)
            if item.endswith(".py"):
                # The name in the compiled file is the one a traceback shows. Never checked against a source: there is none.
                py_compile.compile(target, target + "c", dfile=item, doraise=True, optimize=0,
                                   invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH)
                os.remove(target)
        licences.append((info, texts))
json.dumps(licences)
`;

async function unpack(files) {
    const { loadPyodide } = await import('pyodide');
    const python = await loadPyodide();
    const out = path.join(parts, 'python');
    fs.mkdirSync(out, { recursive: true });
    python.FS.mkdirTree('/out');
    python.FS.mount(python.FS.filesystems.NODEFS, { root: out }, '/out');
    python.globals.set('LEFT_OUT', LEFT_OUT.source.replaceAll('\\/', '/'));
    python.globals.set('WHEELS', python.toPy(files.map(f => [f.name, f.version, new Uint8Array(fs.readFileSync(f.file))])));
    const licences = JSON.parse(python.runPython(UNPACK));
    python.FS.unmount('/out');
    return licences;
}

function licenceText(fromWheels) {
    const line = '='.repeat(78);
    const own = licenceFiles.map(name => [name.replace(/\.txt$/, ''), fs.readFileSync(path.join(engine, 'licenses', name), 'utf8')]);
    const missing = fromWheels.filter(([info, texts]) => !texts.length && !own.some(([name]) => name === info.split(' ')[0])).map(([info]) => info);
    if (missing.length) { throw new Error(`No licence text for ${missing.join(', ')}: add one to engine/licenses`); }
    const all = [...own.map(([name, text]) => [name, text]),
        ...fromWheels.flatMap(([info, texts]) => texts.map(([file, text]) => [`${info}: ${file}`, text]))];
    return ['MarkItDown for VS Code contains the parts below. Each keeps its own licence.', '',
        ...all.flatMap(([title, text]) => [line, title, line, '', text.trim(), ''])].join('\n');
}

function everyFile(dir, base = dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
        ? everyFile(path.join(dir, entry.name), base) : [path.relative(base, path.join(dir, entry.name)).split(path.sep).join('/')]).sort();
}

if (!process.argv.includes('--force') && fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === stamp) {
    console.log('engine/parts is up to date');
    process.stdout.write('', () => process.exit(0)); // on a Mac and on Windows a pipe is not empty before
    await new Promise(() => undefined);
}
const rust = fs.readFileSync(path.join(engine, 'licenses', 'liteparse-rust.txt'), 'utf8');
if (!rust.startsWith(`The Rust parts of LiteParse ${versionOf('@llamaindex/liteparse-wasm')},`)) {
    throw new Error('engine/licenses/liteparse-rust.txt is for another LiteParse: run scripts/rust-licences.py');
}
fs.rmSync(parts, { recursive: true, force: true });
copy(packageDir('pyodide'), PYODIDE, path.join(parts, 'pyodide'));
copy(path.join(packageDir('@llamaindex/liteparse-wasm'), 'pkg'), LITEPARSE, path.join(parts, 'liteparse'));
// Older Node versions, like the one in VS Code 1.82, take a .js file here for the old kind of module.
fs.copyFileSync(path.join(packageDir('@llamaindex/liteparse-wasm'), 'pkg', 'liteparse_wasm.js'), path.join(parts, 'liteparse', 'liteparse_wasm.mjs'));
const files = [];
for (const one of wheels) { files.push({ ...one, file: await wheel(one) }); }
fs.writeFileSync(path.join(parts, 'LICENSES.txt'), licenceText(await unpack(files)));
const made = everyFile(parts);
const forbidden = made.filter(name => FORBIDDEN.test(name));
if (forbidden.length) { fs.rmSync(parts, { recursive: true, force: true }); throw new Error(`These may not be passed on: ${forbidden.join(', ')}`); }
fs.writeFileSync(stampFile, stamp);
const bytes = made.reduce((sum, name) => sum + fs.statSync(path.join(parts, name)).size, 0);
console.log(`engine/parts: ${made.length} files, ${(bytes / 1e6).toFixed(1)} MB`);
process.stdout.write('', () => process.exit(0));
