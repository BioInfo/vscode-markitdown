// Plain-Node unit tests for logic that has no vscode dependency.
// Run after `npm run compile`: node --test scripts/unit-test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import './find-files-test.mjs';
import './environment-test.mjs';
import './front-file-test.mjs';
import './messages-test.mjs';
import './own-process-test.mjs';
import './own-result-test.mjs';
import './which-way-test.mjs';

const require = createRequire(import.meta.url);
const { parsePythonVersion, isSupportedPython, hasKnownWheels, rankByWheels, UV_PYTHON,
    supportedRange, pythonDownload, whyNoPackages, parseSystem, installFailure, SYSTEM_QUERY } = require('../out/python/pythonVersion.js');

const system = (os, arch, release = '25.0.0', musl = false) => ({ os, arch, release, musl });
const SYSTEMS = {
    linux: system('linux', 'x64'), alpine: system('linux', 'x64', '6.6.0', true),
    windows: system('win32', 'x64'), windowsArm: system('win32', 'arm64'),
    mac: system('darwin', 'arm64'), intelMac: system('darwin', 'x64'), macOS13: system('darwin', 'arm64', '22.6.0'),
};

test('parsePythonVersion reads major.minor from --version output', () => {
    assert.deepEqual(parsePythonVersion('Python 3.14.6'), [3, 14]);
    assert.deepEqual(parsePythonVersion('Python 3.10.0\n'), [3, 10]);
    assert.deepEqual(parsePythonVersion('Python 2.7.18'), [2, 7]);
    assert.equal(parsePythonVersion(''), null);
    assert.equal(parsePythonVersion('command not found'), null);
});

test('isSupportedPython accepts 3.10 and newer, with no upper bound', () => {
    for (const v of [[3, 10], [3, 14], [3, 15], [3, 20], [4, 0]]) {
        assert.equal(isSupportedPython(v), true, `expected ${v} supported`);
    }
    for (const v of [[3, 9], [3, 7], [2, 7], null]) {
        assert.equal(isSupportedPython(v), false, `expected ${v} unsupported`);
    }
});

test('rankByWheels tries Pythons with known wheels first and drops unsupported ones', () => {
    const probes = [['python3', [3, 15]], ['python', [2, 7]], ['python3.14', [3, 14]], ['python3.12', [3, 12]], ['x', null]];
    const ranked = system => rankByWheels(probes, p => p[1], () => system).map(p => p[0]);
    assert.deepEqual(ranked(SYSTEMS.linux), ['python3.14', 'python3.12', 'python3']);
    assert.deepEqual(ranked(SYSTEMS.intelMac), ['python3.12', 'python3', 'python3.14']);
    assert.equal(hasKnownWheels([3, 14], SYSTEMS.linux), true);
    assert.equal(hasKnownWheels([3, 15], SYSTEMS.linux), false);
    assert.equal(hasKnownWheels([3, 9], SYSTEMS.linux), false);
    for (const name of ['linux', 'windows', 'windowsArm', 'mac', 'intelMac', 'macOS13']) {
        assert.equal(hasKnownWheels(UV_PYTHON.split('.').map(Number), SYSTEMS[name]), true, `the uv pin must have known wheels on ${name}`);
    }
});

test('each system is sent to a Python that has packages there', () => {
    const urls = {};
    for (const [name, range] of [['linux', '3.10 to 3.14'], ['windows', '3.10 to 3.14'], ['windowsArm', '3.11 to 3.14'],
        ['mac', '3.10 to 3.14'], ['intelMac', '3.10 to 3.13'], ['macOS13', '3.10 to 3.13']]) {
        assert.equal(supportedRange(SYSTEMS[name]), range, name);
        assert.equal(whyNoPackages(SYSTEMS[name]), null, name);
        urls[name] = pythonDownload(SYSTEMS[name]).url;
    }
    assert.match(urls.linux, /astral\.sh\/uv/, 'python.org has no installer for Linux');
    for (const name of ['windows', 'windowsArm', 'mac']) { assert.match(urls[name], /python-314\d+\/$/); }
    for (const name of ['intelMac', 'macOS13']) { assert.match(urls[name], /python-313\d+\/$/); }
    assert.match(whyNoPackages(SYSTEMS.alpine), /Alpine/);
    assert.equal(pythonDownload(SYSTEMS.alpine), null);
    assert.equal(hasKnownWheels([3, 12], SYSTEMS.alpine), false);
});

test('parseSystem reads what an interpreter says it was built for', () => {
    const read = line => { const { os, arch, musl } = parseSystem(line); return [os, arch, musl]; };
    assert.deepEqual(read('SYSTEM win32 win-amd64 64 -\r\n'), ['win32', 'x64', false]);
    assert.deepEqual(read('SYSTEM win32 win-arm64 64 -'), ['win32', 'arm64', false]);
    assert.deepEqual(read('SYSTEM win32 win32 32 -'), ['win32', '32-bit', false]);
    assert.deepEqual(read('SYSTEM linux aarch64 32 -'), ['linux', '32-bit', false]);
    assert.deepEqual(read('SYSTEM linux aarch64 64 musl'), ['linux', 'arm64', true]);
    assert.deepEqual(read(''), read(`SYSTEM ${process.platform} ${process.arch} 64 -`), 'no answer means this system');
    const python = require('node:child_process').spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', SYSTEM_QUERY], { encoding: 'utf8' });
    if (python.status === 0) { assert.match(python.stdout, /^SYSTEM \S+ \S+ (32|64) (musl|-)\s*$/); }
});

test('installFailure tells the network from a missing package', () => {
    const none = what => `ERROR: Could not find a version that satisfies the requirement ${what} (from versions: none)`;
    const offline = "WARNING: Retrying (Retry(total=0)) after connection broken by 'NewConnectionError(...)': /simple/markitdown/";
    assert.equal(installFailure(`${offline}\n${none('markitdown[docx]>=0.1.6')}`), 'network');
    assert.equal(installFailure(none('markitdown[docx]>=0.1.6')), 'no-markitdown');
    assert.equal(installFailure(none('onnxruntime>=1.17.0 (from magika)')), 'other');
    assert.equal(installFailure('error: Failed to fetch: https://pypi.org/simple/pip/'), 'network');
    assert.equal(installFailure('OSError: [Errno 28] No space left on device'), 'disk');
    assert.equal(installFailure('ERROR: ResolutionImpossible'), 'other');
});

// ---------------------------------------------------------------- formats
const { SUPPORTED_EXTENSIONS } = require('../out/formats.js');
const pkg = JSON.parse(require('node:fs').readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));

test('every menu clause lists exactly the supported extensions', () => {
    const fileMenus = Object.values(pkg.contributes.menus).flat()
        .filter(m => m.command === 'markitdown.convertFile' && /resourceExtname/.test(m.when));
    assert.ok(fileMenus.length >= 2, 'expected explorer and editor-title menus');
    for (const m of fileMenus) {
        const listed = m.when.match(/resourceExtname =~ [^(]*\(([^)]+)\)/)[1].split('|').sort();
        assert.deepEqual(listed, [...SUPPORTED_EXTENSIONS].sort(), `menu clause out of sync: ${m.when}`);
    }
});

// ------------------------------------------------------------ output path
const { resolveOutputPath, resolveOutputDir, claimKey } = require('../out/conversion/outputPath.js');
const path = require('node:path');
const taken = (...names) => async p => names.includes(path.basename(p));

test('resolveOutputPath uses name.md when free', async () => {
    assert.equal(path.basename(await resolveOutputPath('/d/a.pdf', { overwriteExisting: false }, taken())), 'a.md');
});

test('resolveOutputPath numbers around existing files', async () => {
    const p = await resolveOutputPath('/d/a.pdf', { overwriteExisting: false }, taken('a.md', 'a-1.md'));
    assert.equal(path.basename(p), 'a-2.md');
});

test('resolveOutputPath throws instead of overwriting when all numbers are taken', async () => {
    const all = ['a.md', ...Array.from({ length: 100 }, (_, i) => `a-${i + 1}.md`)];
    await assert.rejects(resolveOutputPath('/d/a.pdf', { overwriteExisting: false }, taken(...all)), /free filename/);
});

test('resolveOutputPath with overwrite returns name.md even if it exists', async () => {
    assert.equal(path.basename(await resolveOutputPath('/d/a.pdf', { overwriteExisting: true }, taken('a.md'))), 'a.md');
});

test('resolveOutputPath honours outputDir', async () => {
    assert.equal(await resolveOutputPath('/d/a.pdf', { overwriteExisting: false, outputDir: '/out' }, taken()), path.join('/out', 'a.md'));
});

test('resolveOutputDir: empty, absolute, relative to workspace or file', () => {
    assert.equal(resolveOutputDir('', '/w/sub/a.pdf', '/w'), undefined);
    assert.equal(resolveOutputDir('/abs', '/w/sub/a.pdf', '/w'), '/abs');
    assert.equal(resolveOutputDir('md', '/w/sub/a.pdf', '/w'), path.join('/w', 'md'));
    assert.equal(resolveOutputDir('md', '/x/a.pdf', undefined), path.join('/x', 'md'));
});

test('claimKey ignores case only where the file system usually does', () => {
    for (const platform of ['win32', 'darwin']) {
        assert.equal(claimKey('/d/Report.md', platform), claimKey('/d/report.md', platform));
    }
    assert.notEqual(claimKey('/d/Report.md', 'linux'), claimKey('/d/report.md', 'linux'));
});

// ------------------------------------------------------- categorization
const { categorize, ErrorCategory, EnvironmentError, ConversionError, notificationText } = require('../out/utils/errorCategory.js');

test('a path containing "python" or "access" does not change the category', () => {
    const r = categorize(new Error('File not found or not readable: /Users/me/Python projects/access log.pdf'));
    assert.equal(r.category, ErrorCategory.MarkitdownError);
    assert.match(r.message, /Python projects/);
});

test('typed errors keep their message and map to the right category', () => {
    assert.equal(categorize(new EnvironmentError('Found Python 3.9', 'fix')).message, 'Found Python 3.9');
    assert.equal(categorize(new ConversionError('damaged', 'corrupt')).category, ErrorCategory.CorruptInput);
    assert.equal(categorize(new ConversionError('nope', 'unsupported')).category, ErrorCategory.UnsupportedFormat);
    assert.equal(categorize(Object.assign(new Error('Cancelled'), { name: 'ProcessCancelledError' })).category, ErrorCategory.Cancelled);
});

// --------------------------------------------------------------- process
const { runProcess, ProcessTimeoutError, ProcessCancelledError } = require('../out/python/process.js');
const node = process.execPath;

test('runProcess returns exit code and output', async () => {
    const r = await runProcess(node, ['-e', 'process.stdout.write("hi"); process.exit(3)'], { timeoutMs: 10000 });
    assert.equal(r.exitCode, 3);
    assert.equal(r.stdout, 'hi');
});

test('runProcess reports a signal death as exit code -1, not success', { skip: process.platform === 'win32' }, async () => {
    const r = await runProcess(node, ['-e', 'process.kill(process.pid, "SIGKILL")'], { timeoutMs: 10000 });
    assert.equal(r.exitCode, -1);
    assert.equal(r.signal, 'SIGKILL');
});

test('runProcess times out and kills the child', async () => {
    const t0 = Date.now();
    await assert.rejects(runProcess(node, ['-e', 'setTimeout(()=>{}, 60000)'], { timeoutMs: 500 }), ProcessTimeoutError);
    assert.ok(Date.now() - t0 < 5000);
});

test('runProcess can be cancelled', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    await assert.rejects(runProcess(node, ['-e', 'setTimeout(()=>{}, 60000)'], { timeoutMs: 30000, signal: ac.signal }), ProcessCancelledError);
});

test('runProcess decodes UTF-8 split across chunks', async () => {
    const r = await runProcess(node, ['-e', 'const b=Buffer.from("héllo ✓"); process.stdout.write(b.subarray(0,2)); setTimeout(()=>process.stdout.write(b.subarray(2)),50)'], { timeoutMs: 10000 });
    assert.equal(r.stdout, 'héllo ✓');
});

test('a missing venv interpreter under a path with spaces is an environment error', () => {
    const r = categorize(new Error('spawn /Users/x/Library/Application Support/Code/User/globalStorage/bioinfo.markitdown-vscode/markitdown-venv/bin/python ENOENT'));
    assert.equal(r.category, ErrorCategory.EnvironmentMissing);
});

/** A copy of the module of its own: closing it ends it for good. */
function ownProcessModule() {
    const file = require.resolve('../out/python/process.js');
    const before = require.cache[file];
    delete require.cache[file];
    const own = require(file);
    require.cache[file] = before;
    return own;
}
const isAlive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('stop: closing the window ends what runs, and nothing starts after it', { skip: process.platform === 'win32' }, async () => {
    const own = ownProcessModule();
    const running = own.runProcess(node, ['-e', 'setTimeout(()=>{}, 60000)'], { timeoutMs: 30000 });
    await new Promise(r => setTimeout(r, 200));
    own.killAllChildren();
    await assert.rejects(running, own.ProcessCancelledError); // no exit code: the caller would take it for a failed install
    await assert.rejects(own.runProcess(node, ['-e', ''], { timeoutMs: 10000 }), own.ProcessCancelledError);
    own.allowChildren(); // activate() in the same process
    assert.equal((await own.runProcess(node, ['-e', ''], { timeoutMs: 10000 })).exitCode, 0);
});

for (const how of ['cancel', 'timeout']) {
    test(`stop: a ${how} answers when the program has ended, not before`, { skip: process.platform === 'win32' }, async () => {
        let pid = 0;
        const ac = new AbortController();
        // It cleans up for 0.7 s after it was asked to stop.
        const run = runProcess(node, ['-e', 'process.on("SIGTERM", () => setTimeout(() => process.exit(), 700)); setInterval(()=>{}, 1000); console.log(process.pid)'],
            { timeoutMs: how === 'timeout' ? 1500 : 30000, signal: ac.signal, onOutput: text => { pid = Number(text); if (how === 'cancel') { ac.abort(); } } });
        await assert.rejects(run, how === 'timeout' ? ProcessTimeoutError : ProcessCancelledError);
        assert.ok(pid > 0);
        assert.equal(isAlive(pid), false);
    });
}

test('stop: a program that does not end is ended, and the answer comes', { skip: process.platform === 'win32', timeout: 15000 }, async () => {
    let pid = 0;
    const ac = new AbortController();
    const run = runProcess(node, ['-e', 'process.on("SIGTERM", () => {}); setInterval(()=>{}, 1000); console.log(process.pid)'],
        { timeoutMs: 30000, signal: ac.signal, onOutput: text => { pid = Number(text); ac.abort(); } });
    const started = Date.now();
    await assert.rejects(run, ProcessCancelledError);
    assert.ok(Date.now() - started < 8000);
    assert.equal(isAlive(pid), false);
});

test('stop: Windows without taskkill still ends the program', { skip: process.platform === 'win32' }, async () => {
    const before = Object.getOwnPropertyDescriptor(process, 'platform');
    const root = process.env.SystemRoot;
    const ac = new AbortController();
    let pid = 0;
    try {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        process.env.SystemRoot = '/no/such/folder';
        const run = runProcess(node, ['-e', 'setInterval(()=>{}, 1000); console.log(process.pid)'],
            { timeoutMs: 30000, signal: ac.signal, onOutput: text => { pid = Number(text); ac.abort(); } });
        await assert.rejects(run, ProcessCancelledError);
        assert.ok(pid > 0);
        assert.equal(isAlive(pid), false);
    } finally {
        Object.defineProperty(process, 'platform', before);
        if (root === undefined) { delete process.env.SystemRoot; } else { process.env.SystemRoot = root; }
        if (pid > 0 && isAlive(pid)) { process.kill(pid, 'SIGKILL'); }
    }
});

test('stop: a very long time limit is no limit of a millisecond', async () => {
    const r = await runProcess(node, ['-e', 'setTimeout(()=>{}, 300)'], { timeoutMs: 9999999 * 1000 });
    assert.equal(r.exitCode, 0);
});

// --------------------------------------------------------- environment info
test('environment info creates the storage folder its commands run in', async () => {
    const fs = require('node:fs');
    const Module = require('node:module');
    const load = Module._load;
    const vscode = { workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
    Module._load = function (request, ...rest) {
        return request === 'vscode' ? vscode : load.call(this, request, ...rest);
    };
    const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mid-info-'));
    try {
        const { PythonEnvironmentManager } = require('../out/python/environmentManager.js');
        const storage = path.join(tmp, 'not', 'created', 'yet');
        const manager = new PythonEnvironmentManager(
            { globalStorageUri: { fsPath: storage }, extensionPath: tmp }, { log() {}, append() {} });
        const info = await manager.describeEnvironment();
        assert.match(info, /not built/);
        assert.ok(fs.existsSync(storage), 'storage folder was not created');
    } finally {
        Module._load = load;
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('notificationText puts one period between message and suggestion', () => {
    const text = m => notificationText(categorize(new EnvironmentError(m, 'Install uv.')));
    assert.equal(text('No venv module.'), 'No venv module. Install uv.');
    assert.equal(text('Python not found'), 'Python not found. Install uv.');
});
