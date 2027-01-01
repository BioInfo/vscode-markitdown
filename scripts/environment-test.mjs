// Tests of the Python environment manager outside VS Code: a stand-in `vscode`
// module, and a shell script in place of the environment's Python.
// unit-test.mjs loads this file, so `npm run test:unit` runs both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const settings = {};
const shown = [];
const channel = { append() {}, appendLine() {}, clear() {}, show() {}, dispose() {} };
const vscode = {
    window: {
        createOutputChannel: () => channel,
        showWarningMessage: async text => { shown.push(text); },
        showErrorMessage: async text => { shown.push(text); },
    },
    workspace: { getConfiguration: () => ({ get: (key, fallback) => settings[key] ?? fallback }) },
};
const load = Module._load;
Module._load = function (request, ...rest) {
    return request === 'vscode' ? vscode : load.call(this, request, ...rest);
};
const { PythonEnvironmentManager, TIMEOUTS } = require('../out/python/environmentManager.js');
const { ErrorHandler, categorize, ErrorCategory } = require('../out/utils/errorHandler.js');

// The stand-in for Python is a shell script, which Windows cannot start.
const skip = process.platform === 'win32';

/**
 * A shell script that answers like Python. `-m venv` makes a copy of it, so
 * `$0` tells an environment's Python from the one it was made with. Commands
 * are written as /bin/x because the tests of the search empty PATH.
 */
function fakePython(file, calls, { pip = 'exit 0', check = 'exit 0', convert = `echo 'RESULT:{"ok": true, "chars": 5}'`, version = '3.12.1',
    venv = '/bin/mkdir -p "$3/bin" && /bin/cp "$0" "$3/bin/python"' }) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh
echo "telemetry=$ORT_DISABLE_TELEMETRY $0 $*" >> "${calls}"
case "$*" in
    *--version*) echo "Python ${version}" ;;
    "-m venv "*) ${venv} ;;
    *"pip install"*) ${pip} ;;
    *" check"*) echo 0.1.9; ${check} ;;
    *" convert "*) ${convert} ;;
esac
`, { mode: 0o755 });
}

/** An environment whose `check` passes, built by an older extension, with a pip that fails or works. */
function oldEnvironment(t, stub) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markitdown-env-'));
    // The windows of a test may still be removing old environments.
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    const calls = path.join(dir, 'calls.log');
    const python = path.join(dir, 'markitdown-venv', 'bin', 'python');
    fakePython(python, calls, stub);
    fs.writeFileSync(path.join(dir, 'markitdown-venv', '.markitdown-stamp'), 'an older extension');
    // Without uv, and with no other Python to fall back to than this one.
    Object.assign(settings, { useUv: false, pythonPath: python });
    shown.length = 0;
    const newWindow = () => new PythonEnvironmentManager(
        { globalStorageUri: { fsPath: dir }, extensionPath: dir }, new ErrorHandler());
    return { dir, python, newWindow, calls: () => fs.readFileSync(calls, 'utf8').trim().split('\n'), callsFile: calls,
        folders: () => fs.readdirSync(dir).filter(n => /venv/.test(n) && !n.endsWith('.lock')).sort() };
}
/** Only these programs exist for the extension: { python3: {stub}, uv: 'shell text' }. */
function onlyPrograms(t, env, programs) {
    const bin = path.join(env.dir, 'path');
    fs.mkdirSync(bin);
    for (const [name, stub] of Object.entries(programs)) {
        if (typeof stub === 'string') {
            fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${stub}\n`, { mode: 0o755 });
        } else {
            fakePython(path.join(bin, name), env.callsFile, stub);
        }
    }
    const before = { PATH: process.env.PATH, HOME: process.env.HOME };
    Object.assign(process.env, { PATH: bin, HOME: env.dir });
    t.after(() => Object.assign(process.env, before));
    settings.pythonPath = '';
}
async function until(what, condition) {
    for (let i = 0; i < 100; i++) {
        if (condition()) { return; }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail(`did not happen: ${what}`);
}
const fails = async promise => {
    const error = await promise.then(() => assert.fail('it did not fail'), e => e);
    const { category, message, suggestion } = categorize(error);
    return { category, text: `${message} ${suggestion ?? ''}` };
};
const lastConvert = env => env.calls().filter(c => c.includes(' convert ')).pop();
const convert = manager => manager.convertFile('/in.pdf', '/out.md', { timeoutMs: 5000 });
const installs = env => env.calls().filter(c => c.includes('pip install') && c.includes('markitdown[')).length;
const liteparse = env => env.calls().filter(c => c.includes('pip install') && c.includes('liteparse==')).length;

test('a failed update keeps the environment that works', { skip }, async t => {
    const env = oldEnvironment(t, { pip: 'echo "no network" >&2; exit 1' });
    const manager = env.newWindow();
    await manager.initialize();
    assert.ok(fs.existsSync(env.python), 'the environment is still there');
    assert.equal((await convert(manager)).chars, 5);
    assert.equal(shown.length, 1, 'the person is told once');

    await manager.initialize();
    assert.equal(installs(env), 1, 'the same window does not wait for the network again');
    assert.equal(shown.length, 1);

    await env.newWindow().initialize();
    assert.equal(installs(env), 2, 'the next window tries the update again');
});

const crashes = 'case "$*" in *--pdf-markitdown*) echo \'RESULT:{"v": 2, "ok": true, "chars": 5, "warnings": ["1 picture was left out."]}\' ;; *) kill -ABRT $$ ;; esac';
const convertThis = (manager, file, more) => manager.convertFile(file, '/out.md', { timeoutMs: 5000, pdfHeaders: true, ...more });

test('LiteParse taking the whole process down leaves the PDF to markitdown, once, and says so', { skip }, async t => {
    const env = oldEnvironment(t, { convert: crashes });
    const manager = env.newWindow();
    await manager.initialize();
    const converts = () => env.calls().filter(c => c.includes(' convert '));
    const pdf = await convertThis(manager, '/in.PDF');
    assert.equal(pdf.chars, 5);
    assert.deepEqual(pdf.warnings, ['LiteParse could not read this PDF, so markitdown did. Compare the Markdown with the PDF.', '1 picture was left out.']);
    assert.equal(converts().length, 2);
    const zip = await convertThis(manager, '/in.zip');
    assert.match(zip.warnings[0], /^LiteParse could not read a PDF in this ZIP file, so markitdown read them all\./);
    assert.equal(converts().length, 4);
    assert.match((await fails(convertThis(manager, '/in.docx'))).text, /stopped without a result/);
    assert.equal(converts().length, 5, 'only a file that may hold a PDF is tried again');
});

test('markitdown crashing on a PDF is not tried again', { skip }, async t => {
    const env = oldEnvironment(t, { convert: 'kill -ABRT $$' });
    const manager = env.newWindow();
    await manager.initialize();
    assert.match((await fails(convertThis(manager, '/in.pdf', { pdfWithMarkitdown: true }))).text, /stopped without a result/);
    assert.equal(env.calls().filter(c => c.includes(' convert ')).length, 1);
    assert.match((await fails(convertThis(manager, '/in.pdf'))).text, /stopped without a result/);
    assert.equal(env.calls().filter(c => c.includes(' convert ')).length, 3, 'once more, then it is over');
});

const withoutLiteparse = output => `case "$*" in *liteparse*) echo "${output}" >&2; exit 1 ;; esac`;

test('a system without a LiteParse package gets an environment, and LiteParse is tried again after a month', { skip }, async t => {
    const env = oldEnvironment(t, { pip: withoutLiteparse('ERROR: No matching distribution found for liteparse==2.26.0') });
    await env.newWindow().initialize();
    const active = () => fs.readFileSync(path.join(env.dir, 'active-environment'), 'utf8');
    const first = active();
    assert.ok(env.calls().some(c => c.includes('--only-binary liteparse liteparse==')), 'it is never compiled');
    await env.newWindow().initialize();
    assert.equal(liteparse(env), 1, 'the next window does not try it again');

    const longAgo = new Date(Date.now() - 31 * 24 * 3600 * 1000);
    fs.utimesSync(path.join(env.dir, first, '.markitdown-no-liteparse'), longAgo, longAgo);
    await env.newWindow().initialize();
    assert.equal(liteparse(env), 2);
    assert.notEqual(active(), first);
    assert.deepEqual(shown, []);
});

test('a connection lost before LiteParse keeps the old environment and tries again', { skip }, async t => {
    const env = oldEnvironment(t, { pip: withoutLiteparse('ERROR: NewConnectionError: Connection refused') });
    await env.newWindow().initialize();
    assert.deepEqual(env.folders(), ['markitdown-venv']);
    assert.equal(shown.length, 1);
    await env.newWindow().initialize();
    assert.equal(liteparse(env), 2);
});

test('an update that works is not tried again', { skip }, async t => {
    const env = oldEnvironment(t, { pip: 'exit 0' });
    await env.newWindow().initialize();
    await env.newWindow().initialize();
    assert.equal(installs(env), 1);
    assert.deepEqual(shown, []);
});

test('a failed update of an environment that does not work still rebuilds it', { skip }, async t => {
    const env = oldEnvironment(t, { pip: '[ -e "$0.online" ] || [ -e "${0%/venv-*}/online" ]', check: 'case "$0" in *markitdown-venv*) exit 1;; esac' });
    const manager = env.newWindow();
    await assert.rejects(manager.initialize());
    assert.deepEqual(env.folders(), ['markitdown-venv'], 'nothing half-built stays');
    fs.writeFileSync(path.join(env.dir, 'online'), '');
    await manager.initialize();
    await convert(manager);
    assert.match(lastConvert(env), /\/venv-/, 'the broken environment is not used any more');
});

test('every Python the extension starts has the telemetry of onnxruntime switched off', { skip }, async t => {
    const env = oldEnvironment(t, { pip: 'exit 0' });
    const manager = env.newWindow();
    await manager.initialize();
    await convert(manager);
    await manager.describeEnvironment();
    for (const kind of ['--version', 'pip install', ' check', ' convert ']) {
        assert.ok(env.calls().some(c => c.includes(kind)), `${kind} was started`);
    }
    assert.deepEqual(env.calls().filter(c => !c.startsWith('telemetry=1 ')), []);
});

test('Rebuild keeps the environment that works until the new one does', { skip }, async t => {
    const env = oldEnvironment(t, { pip: '[ -e "${0%/venv-*}/online" ] || { echo "error sending request" >&2; exit 1; }' });
    const manager = env.newWindow();
    const { text, category } = await fails(manager.rebuild());
    assert.equal(category, ErrorCategory.EnvironmentMissing);
    assert.match(text, /could not be reached.*still works and stays in use/s);
    await manager.initialize();
    assert.equal((await convert(manager)).chars, 5);
    assert.deepEqual(env.folders(), ['markitdown-venv']);

    const other = env.newWindow();
    await other.initialize();
    fs.writeFileSync(path.join(env.dir, 'online'), '');
    await manager.rebuild();
    await convert(other);
    assert.match(lastConvert(env), /\/venv-/, 'a window that was open before uses the new one too');
});

test('a new environment that fails its check does not replace one that works', { skip }, async t => {
    const env = oldEnvironment(t, { check: 'case "$0" in */venv-*) echo broken >&2; exit 1;; esac' });
    const manager = env.newWindow();
    await manager.initialize();
    await convert(manager);
    assert.match(lastConvert(env), /markitdown-venv/);
    assert.deepEqual(env.folders(), ['markitdown-venv']);
    assert.equal(shown.length, 1);
});

test('a cancelled update leaves the old environment in use and nothing half-built', { skip }, async t => {
    const env = oldEnvironment(t, { pip: '/bin/sleep 20' });
    const manager = env.newWindow();
    let cancel;
    const token = { isCancellationRequested: false, onCancellationRequested: f => { cancel = f; return { dispose() {} }; } };
    const setup = fails(manager.initialize(undefined, token));
    await until('pip runs', () => fs.existsSync(env.callsFile) && installs(env) === 1);
    cancel();
    assert.equal((await setup).category, ErrorCategory.Cancelled);
    assert.deepEqual(env.folders(), ['markitdown-venv']);
    await manager.initialize();
    assert.equal((await convert(manager)).chars, 5);
    assert.equal(installs(env), 1, 'the next conversion does not start the update again');
});

test('what a crashed build left behind is not used, and is removed', { skip }, async t => {
    const env = oldEnvironment(t, {});
    const half = path.join(env.dir, 'venv-abc', 'bin', 'python');
    fakePython(half, env.callsFile, {});
    const lock = path.join(env.dir, 'markitdown-venv.lock');
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: 2 ** 30, time: Date.now() }));
    const manager = env.newWindow();
    await manager.initialize();
    await convert(manager);
    assert.doesNotMatch(lastConvert(env), /venv-abc/);
    await until('the half-built folder is gone', () => !fs.existsSync(path.dirname(path.dirname(half))));
});

test('an environment of 0.4.2 that is current is used without a build', { skip }, async t => {
    const env = oldEnvironment(t, {});
    await env.newWindow().initialize();
    const active = env.folders().find(n => n !== 'markitdown-venv');
    fs.copyFileSync(path.join(env.dir, active, '.markitdown-stamp'), path.join(env.dir, 'markitdown-venv', '.markitdown-stamp'));
    fs.rmSync(path.join(env.dir, 'active-environment'));
    const manager = env.newWindow();
    await manager.initialize();
    await convert(manager);
    assert.equal(installs(env), 1);
    assert.match(lastConvert(env), /markitdown-venv/);
});

test('an old environment is removed when nothing uses it any more', { skip }, async t => {
    const stub = { convert: `[ -e "\${0%/venv-*}/slow" ] && /bin/sleep 1; [ -e "$0" ] && echo 'RESULT:{"ok": true, "chars": 5}'` };
    const env = oldEnvironment(t, stub);
    onlyPrograms(t, env, { python3: stub });
    const manager = env.newWindow();
    await manager.initialize();
    const [, first] = env.folders();
    await new Promise(resolve => setTimeout(resolve, 300)); // the removal runs in the background
    assert.deepEqual(env.folders(), ['markitdown-venv', first], 'a window of 0.4.x may still convert with the first one');
    const hours = Date.now() / 1000 - 2 * 3600;
    fs.utimesSync(path.join(env.dir, 'active-environment'), hours, hours);
    await env.newWindow().initialize();
    await until('the environment of 0.4.x is gone', () => env.folders().join() === first);

    fs.writeFileSync(path.join(env.dir, 'slow'), '');
    const running = convert(manager);
    await until('a conversion runs', () => env.calls().some(c => c.includes(' convert ')));
    const other = env.newWindow();
    await other.rebuild();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.ok(env.folders().includes(first), 'it stays while a conversion runs from it');
    assert.equal((await running).chars, 5);
    await env.newWindow().initialize();
    await until('it is gone after that', () => !env.folders().includes(first) && env.folders().length === 1);
});

// What uv 0.14.0 does with a folder that exists, and without a network.
const uvVenv = `case "$*" in
    --version) echo "uv 0.14.0" ;;
    venv*) for last; do :; done
        [ -e "$last" ] && { echo "error: Failed to create virtual environment" >&2; echo "  cause: A virtual environment already exists at: $last" >&2; exit 2; }
        /bin/mkdir -p "$last/bin" && /bin/cp "$TEST_PYTHON" "$last/bin/python" ;;
esac`;

test('an environment whose Python was removed is built again, with uv alone', { skip }, async t => {
    const env = oldEnvironment(t, {});
    const real = path.join(env.dir, 'uv-python');
    fs.renameSync(env.python, real);
    fs.symlinkSync(path.join(env.dir, 'removed'), env.python);
    onlyPrograms(t, env, { uv: uvVenv.replace('$TEST_PYTHON', real) });
    settings.useUv = true;
    const manager = env.newWindow();
    assert.match(await manager.describeEnvironment(), /Python was removed/);
    await manager.initialize();
    assert.equal((await convert(manager)).chars, 5);
});

test('an environment made for another computer is built again', { skip }, async t => {
    const env = oldEnvironment(t, {});
    onlyPrograms(t, env, { python3: {} });
    // The first bytes of a program, for a processor that does not exist.
    fs.writeFileSync(env.python, Buffer.from('7f454c4602010100000000000000000002000000', 'hex'));
    const manager = env.newWindow();
    await manager.initialize();
    assert.equal((await convert(manager)).chars, 5);
});

test('a check that only takes too long changes nothing', { skip }, async t => {
    const env = oldEnvironment(t, { check: '[ ! -e "${0%/venv-*}/slow" ] || exec /bin/sleep 5' });
    await env.newWindow().initialize();
    fs.writeFileSync(path.join(env.dir, 'slow'), '');
    const before = { ...TIMEOUTS };
    TIMEOUTS.check = 300;
    t.after(() => Object.assign(TIMEOUTS, before));
    await env.newWindow().initialize();
    assert.equal(installs(env), 1);
    assert.deepEqual(shown, []);
});

for (const [what, answer] of [
    ['has no Python behind it (Windows: exit code 103)', 'exit 103'],
    ['has lost markitdown', `echo 'RESULT:{"ok": false, "error_type": "error", "error": "No module named '"'markitdown'"'"}'; exit 1`],
]) {
    test(`an environment that ${what} while the window is open is built again`, { skip }, async t => {
        const broken = '"${0%/bin/python}/broken"';
        const env = oldEnvironment(t, { check: `[ ! -e ${broken} ]`,
            convert: `[ -e ${broken} ] || { echo 'RESULT:{"ok": true, "chars": 5}'; exit 0; }; ${answer}` });
        const manager = env.newWindow();
        await manager.initialize();
        fs.writeFileSync(path.join(env.dir, env.folders().pop(), 'broken'), '');
        assert.equal((await fails(convert(manager))).category, ErrorCategory.EnvironmentMissing);
        await manager.initialize();
        assert.equal((await convert(manager)).chars, 5);
    });
}

test('a file that fails in an environment that works stays a failed file', { skip }, async t => {
    const env = oldEnvironment(t, { convert: 'exit 9' });
    const manager = env.newWindow();
    await manager.initialize();
    const { category, text } = await fails(convert(manager));
    assert.equal(category, ErrorCategory.MarkitdownError);
    assert.match(text, /exit code 9/);
    assert.equal(env.calls().filter(c => c.includes(' check')).length, 2, 'one check, not one for each step');
});

test('a Python that cannot create an environment hands over to the next one', { skip }, async t => {
    const before = { ...TIMEOUTS };
    t.after(() => Object.assign(TIMEOUTS, before));
    for (const venv of [
        'exec /bin/sleep 5',
        'exit 1',
        'echo "Actual environment location may have moved due to redirects, links or junctions."', // the Microsoft Store's, which exits 0
    ]) {
        await t.test(venv, async t => {
            const env = oldEnvironment(t, {});
            fs.rmSync(path.dirname(path.dirname(env.python)), { recursive: true });
            onlyPrograms(t, env, { python3: { venv }, 'python3.12': {} });
            TIMEOUTS.createVenv = 500;
            const manager = env.newWindow();
            await manager.initialize();
            TIMEOUTS.createVenv = before.createVenv;
            assert.equal((await convert(manager)).chars, 5);
        });
    }
});

test('Python from the Microsoft Store alone is named', { skip }, async t => {
    const env = oldEnvironment(t, {});
    fs.rmSync(path.dirname(path.dirname(env.python)), { recursive: true });
    onlyPrograms(t, env, { python3: { venv: 'echo "Actual environment location may have moved due to redirects, links or junctions."' } });
    const { text } = await fails(env.newWindow().initialize());
    assert.match(text, /Microsoft Store/);
    assert.match(text, /Install .*Python 3\.\d+ to 3\.\d+, or uv/);
});

test('without a network, uv alone says so and not to turn uv off', { skip }, async t => {
    const env = oldEnvironment(t, {});
    fs.rmSync(path.dirname(path.dirname(env.python)), { recursive: true });
    onlyPrograms(t, env, { uv: `[ "$1" = --version ] && exit 0
echo 'error: Request failed after 3 retries in 6.0s' >&2
echo '  cause: Failed to download \`https://github.com/astral-sh/python-build-standalone/releases/download/x.tar.gz\`' >&2
echo '  cause: error sending request for url (https://github.com/astral-sh/python-build-standalone/releases/download/x.tar.gz)' >&2
exit 2` });
    settings.useUv = true;
    const { text } = await fails(env.newWindow().initialize());
    assert.match(text, /could not reach the network/);
    assert.doesNotMatch(text, /useUv/);
});

test('pypi.org is blamed only when it was out of reach, and then no other Python is tried', { skip }, async t => {
    const setup = async (t, pip, version) => {
        const env = oldEnvironment(t, {});
        fs.rmSync(path.dirname(path.dirname(env.python)), { recursive: true });
        onlyPrograms(t, env, { python3: { pip, version }, 'python3.12': { pip } });
        return { env, ...await fails(env.newWindow().initialize()) };
    };
    const missing = what => `echo "ERROR: Could not find a version that satisfies the requirement ${what} (from versions: none)" >&2; exit 1`;
    await t.test('out of reach', async t => {
        const { env, text } = await setup(t, `echo "WARNING: Retrying after connection broken by 'NewConnectionError(...)': /simple/markitdown/" >&2; ${missing('markitdown>=0.1.6')}`);
        assert.match(text, /pypi\.org.*could not be reached/);
        assert.equal(installs(env), 1);
    });
    await t.test('no package for this system', async t => {
        const { env, text } = await setup(t, missing('onnxruntime>=1.17.0'));
        assert.doesNotMatch(text, /pypi|reach/);
        assert.match(text, /onnxruntime/);
        assert.equal(installs(env), 2);
    });
});

test('a system without packages is told so plainly', { skip }, async t => {
    const stub = answer => ({ pip: 'echo "ERROR: ResolutionImpossible" >&2; exit 1',
        // The answer to the question what the interpreter was built for.
        venv: '/bin/mkdir -p "$3/bin" && /bin/cp "$0" "$3/bin/python" ;;\n    "-c "*) echo "SYSTEM ' + answer + '"' });
    for (const [answer, says, version] of [
        ['linux x86_64 64 musl', /no package for Alpine/],
        ['win32 win32 32 -', /no package for 32-bit Python/],
        ['win32 win-arm64 64 -', /Python 3\.10 does not work here.*3\.11 to 3\.14/, '3.10.4'],
        ['darwin x86_64 64 -', /Python 3\.14 does not work here.*3\.10 to 3\.13/, '3.14.2'],
    ]) {
        await t.test(answer, async t => {
            const env = oldEnvironment(t, {});
            fs.rmSync(path.dirname(path.dirname(env.python)), { recursive: true });
            onlyPrograms(t, env, { python3: { ...stub(answer), ...(version ? { version } : {}) } });
            assert.match((await fails(env.newWindow().initialize())).text, says);
        });
    }
});

test('the button leads to a Python that works here', async () => {
    const { pythonDownload } = require('../out/python/pythonVersion.js');
    const download = pythonDownload();
    const opened = [];
    vscode.window.showErrorMessage = async (_text, ...buttons) => buttons[2];
    vscode.env = { openExternal: url => opened.push(url) };
    vscode.Uri = { parse: url => url };
    const { EnvironmentError } = require('../out/utils/errorHandler.js');
    new ErrorHandler().handleError(new EnvironmentError('No Python.'), 'test');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(opened, download ? [download.url] : []);
});
