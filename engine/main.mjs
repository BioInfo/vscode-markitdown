// The process that converts without an installed Python: Python in WebAssembly with our own runner, and LiteParse for PDFs.
// src/python/ownProcess.ts starts it and talks to it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import { limitMemory } from './ceiling.mjs';
import { loadPyodide } from './parts/pyodide/pyodide.mjs';

const ceiling = Number(process.env.MARKITDOWN_MEMORY);
const here = path.dirname(fileURLToPath(import.meta.url));
// Two ways to notice that VS Code is gone: between files the channel closes, and during one, when this thread is blocked, the watcher looks.
process.on('disconnect', () => process.exit());
new Worker(new URL('./watch.mjs', import.meta.url), { workerData: Number(process.env.MARKITDOWN_PARENT) }).unref();
limitMemory(ceiling);

let out = [], err = [];
const python = await loadPyodide({ stdout: line => out.push(line), stderr: line => err.push(line) });
const { FS } = python;
const mount = (folder, at) => { FS.mkdirTree(at); FS.mount(FS.filesystems.NODEFS, { root: folder }, at); };
mount(here, '/engine');
mount(path.join(here, '..', 'python'), '/runner');
FS.mkdirTree('/in');

let reader; // the thread that reads PDFs, from the first PDF on
function startReader() {
    const { port1, port2 } = new MessageChannel();
    const flag = new SharedArrayBuffer(4);
    const thread = new Worker(new URL('./pdf.mjs', import.meta.url), { workerData: { port: port2, flag, ceiling }, transferList: [port2] });
    thread.on('error', () => undefined);
    thread.unref();
    port1.unref();
    return { port: port1, answered: new Int32Array(flag), thread };
}

let input; // the real file behind /in, which the thread opens itself
let results; // the real folder behind /out
// Python for WebAssembly has no os.link, which puts a finished result in its place without ever replacing a file.
python.registerJsModule('engine_bridge', {
    link(from, to) {
        try {
            fs.linkSync(path.join(results, path.basename(from)), path.join(results, path.basename(to)));
            return '';
        } catch (error) {
            return error.code ?? 'EIO';
        }
    },
});
python.registerJsModule('liteparse_bridge', {
    parse(file, settings) {
        reader ??= startReader();
        Atomics.store(reader.answered, 0, 0);
        // A PDF out of a ZIP lies in Python's own folders, which the thread can't see. It gets the bytes, never a file on the disk.
        reader.port.postMessage({ ...(file === input.inside ? { file: input.real } : { data: FS.readFile(file) }), settings: JSON.parse(settings) });
        Atomics.wait(reader.answered, 0, 0);
        const answer = receiveMessageOnPort(reader.port).message;
        if (answer.endsWith('"broken":true}')) { void reader.thread.terminate(); reader = undefined; }
        return answer;
    },
});

const runner = python.runPython(`
import sys
sys.path[:0] = ["/engine/python", "/runner", "/engine/parts/python"]
from start import main
main
`);
if (process.platform === 'win32') { python.runPython('import markitdown_runner; markitdown_runner.NEWLINE = "\\r\\n"'); }

process.on('message', ({ id, args }) => {
    const [from, to] = args.slice(-2);
    const name = path.basename(from), mounted = [];
    out = []; err = [];
    results = path.dirname(to);
    let exitCode;
    try {
        for (const [folder, at] of [[from, '/real'], [to, '/out']]) {
            const real = at === '/real' && fs.existsSync(folder) ? fs.realpathSync(folder) : folder;
            mount(path.dirname(real), at);
            mounted.push(at);
            if (at === '/real') {
                // A link, so that the file keeps the name the person sees: the type goes by it.
                FS.symlink(`/real/${path.basename(real)}`, `/in/${name}`);
                input = { inside: `/in/${name}`, real };
            }
        }
        exitCode = runner(python.toPy([...args.slice(0, -2), input.inside, `/out/${path.basename(to)}`]));
    } catch (error) {
        err.push(String(error));
        if (mounted.length === 2 && error?.constructor?.name !== 'PythonError') { fs.writeSync(2, err.join('\n')); process.exit(70); } // Python itself is broken
        exitCode = 1;
    } finally {
        if (mounted.length) { FS.unlink(`/in/${name}`); }
        for (const at of mounted) { FS.unmount(at); }
    }
    let stdout = out.join('\n'), stderr = err.join('\n');
    if (exitCode !== 0) { // a message for the person has the names they know
        for (const [inside, outside] of [[`/in/${name}`, from], ['/real/', path.join(path.dirname(from), path.sep)], ['/out/', path.join(results, path.sep)]]) {
            stdout = stdout.replaceAll(inside, () => JSON.stringify(outside).slice(1, -1));
            stderr = stderr.replaceAll(inside, () => outside);
        }
    }
    // Python never gives memory back. After a file that was too large the next one needs a new process.
    const full = /"error_type": "memory"/.test(stdout);
    process.send({ id, exitCode, stdout, stderr, memory: full ? Number.MAX_SAFE_INTEGER : process.memoryUsage().rss });
});
process.send({ ready: true });
