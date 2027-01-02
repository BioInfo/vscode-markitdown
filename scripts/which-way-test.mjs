// MD-24: who converts with an installed Python, and who with what we bring along. unit-test.mjs loads this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Converter } = require('../out/conversion/way.js');
const { BuiltIn } = require('../out/python/builtIn.js');
const { StartError } = require('../out/python/ownProcess.js');
const { ProcessCancelledError } = require('../out/python/process.js');
const { EnvironmentError, ConversionError } = require('../out/utils/errorCategory.js');

const DONE = { chars: 5, warnings: [], stderr: '' };
const PLAIN = { keepDataUris: false, transcribeAudio: false, pdfWithMarkitdown: false, pdfHeaders: true, noClobber: true, timeoutMs: 60000 };

/** A Converter between two stand-ins. `did` holds what was asked of them, in order. */
function place({ environment = false, works = true, pythonPath = '', node = 22, python, builtIn, setUp } = {}) {
    const did = [], log = [];
    const say = (what, then) => async (...args) => { did.push(what); return then ? then(...args) : DONE; };
    const converter = new Converter({
        python: {
            hasEnvironment: async () => { did.push('look at the disk'); return environment; },
            works: async () => { did.push('start Python'); return works; },
            convertFile: say('python', python),
        },
        builtIn: { convertFile: say('built in', builtIn) },
        setUp: say('set up', setUp), pythonPath: () => pythonPath, log: line => log.push(line), node,
    });
    return { did, log, converter, go: (file, more = {}) => converter.convertFile(file, '/nowhere/out.md', { ...PLAIN, ...more }) };
}

test('which way: a setting that asks for Python gets Python, and nothing else is tried', async () => {
    const asks = [
        [{ pythonPath: '/usr/bin/python3' }, 'a.docx', {}],
        [{}, 'a.docx', { pdfWithMarkitdown: true }],
        ...['a.mp3', 'a.WAV', 'a.m4a', 'a.mp4'].map(file => [{}, file, { transcribeAudio: true }]),
    ];
    for (const [where, file, more] of asks) {
        const p = place(where);
        await p.go(file, more);
        assert.deepEqual(p.did, ['set up', 'python'], `${file} ${JSON.stringify({ ...where, ...more })}`);
    }
});

test('which way: transcription asks for Python only for a sound', async () => {
    for (const file of ['a.docx', 'a.pdf', 'a.zip']) {
        const p = place();
        await p.go(file, { transcribeAudio: true });
        assert.deepEqual(p.did, ['look at the disk', 'built in'], file);
    }
    const p = place();
    await p.go('a.mp3');
    assert.deepEqual(p.did, ['look at the disk', 'built in'], 'a sound with the setting off');
});

test('which way: an environment that works stays in use, and is looked at once in a window', async () => {
    const p = place({ environment: true });
    await Promise.all([p.go('a.docx'), p.go('b.pdf')]);
    await p.go('c.xlsx');
    assert.deepEqual(p.did, ['look at the disk', 'start Python', 'python', 'python', 'python']);
    p.converter.forget();
    await p.go('d.docx');
    assert.equal(p.did.filter(d => d === 'start Python').length, 2, 'after "Rebuild Environment" it looks again');
});

test('which way: without an environment no program is started and nothing is set up', async () => {
    const p = place();
    await p.go('a.docx');
    await p.go('b.pdf');
    assert.deepEqual(p.did, ['look at the disk', 'built in', 'built in']);
});

test('which way: an environment that was broken before converts built in', async () => {
    const p = place({ environment: true, works: false });
    await p.go('a.docx');
    assert.deepEqual(p.did, ['look at the disk', 'start Python', 'built in']);
});

test('which way: an environment that breaks during a file: that file converts built in, with one line in the log', async () => {
    const p = place({ environment: true, python: () => { throw new EnvironmentError('Its Python is missing.'); } });
    assert.deepEqual(await p.go('a.docx'), DONE);
    await p.go('b.docx');
    assert.deepEqual(p.did, ['look at the disk', 'start Python', 'python', 'built in', 'built in'], 'no setup, and Python is not tried again');
    assert.equal(p.log.length, 1);
    assert.match(p.log[0], /Its Python is missing/);
});

test('which way: an answer about the file stands, and nothing converts twice', async () => {
    const answers = [new ConversionError('damaged', 'corrupt'), new ConversionError('locked', 'password'), new ConversionError('too large', 'memory'),
        new ConversionError('there', 'exists'), new Error('Stopped after 600s.'), new ProcessCancelledError()];
    for (const answer of answers) {
        const p = place({ environment: true, python: () => { throw answer; } });
        await assert.rejects(p.go('a.pdf'), error => error === answer);
        assert.deepEqual(p.did, ['look at the disk', 'start Python', 'python'], answer.message);
        const q = place({ builtIn: () => { throw answer; } });
        await assert.rejects(q.go('a.pdf'), error => error === answer);
        assert.deepEqual(q.did, ['look at the disk', 'built in'], `built in: ${answer.message}`);
    }
});

test('which way: when the built-in way does not start, Python takes over, and it is not tried again', async () => {
    const p = place({ builtIn: () => { throw new StartError('no such engine'); } });
    assert.deepEqual(await p.go('a.docx'), DONE);
    await p.go('b.docx');
    assert.deepEqual(p.did, ['look at the disk', 'built in', 'set up', 'python', 'set up', 'python']);
    assert.equal(p.log.length, 1);
    assert.match(p.log[0], /no such engine/);
});

test('which way: a VS Code before 1.82 stays with Python', async () => {
    const p = place({ node: 16 });
    await p.converter.prepare('a.docx', PLAIN);
    await p.go('a.docx');
    assert.equal(p.did[0], 'set up', 'before the first file, as today');
    assert.ok(!p.did.includes('built in'));
    const q = place({ node: 18 });
    await q.converter.prepare('a.docx', PLAIN);
    await q.go('a.docx');
    assert.deepEqual(q.did, ['look at the disk', 'built in']);
});

test('which way: without a Python the message names the setting and what works without it', async () => {
    const none = () => { throw new EnvironmentError('No Python was found.', 'Install Python.'); };
    for (const [where, file, more, name, without] of [
        [{ pythonPath: '/x' }, 'a.docx', {}, 'markitdown.pythonPath', /Without this setting/],
        [{}, 'a.pdf', { pdfWithMarkitdown: true }, 'markitdown.pdfEngine', /Without this setting/],
        [{}, 'a.mp3', { transcribeAudio: true }, 'markitdown.audioTranscription', /All other files convert without it/],
    ]) {
        const p = place({ ...where, setUp: none });
        await assert.rejects(p.go(file, more), error => error instanceof EnvironmentError && error.message.startsWith(`"${name}"`)
            && without.test(error.message) && error.message.endsWith('No Python was found.') && error.suggestion === 'Install Python.');
        await assert.rejects(p.converter.prepare(file, { ...PLAIN, ...more }), error => error.message.startsWith(`"${name}"`));
        assert.ok(!p.did.includes('built in'), 'never quietly the other way');
    }
    const old = place({ node: 16, setUp: none });
    await assert.rejects(old.go('a.docx'), { message: 'No Python was found.' }, 'nobody asked, so it says only that');
    const cancelled = place({ pythonPath: '/x', setUp: () => { throw new ProcessCancelledError(); } });
    await assert.rejects(cancelled.go('a.docx'), { name: 'ProcessCancelledError' });
});

test('which way: only a sound in a folder waits for Python', () => {
    const on = { ...PLAIN, transcribeAudio: true };
    assert.equal(place().converter.asksForSpeech('a.mp3', on), true);
    assert.equal(place().converter.asksForSpeech('a.docx', on), false);
    assert.equal(place().converter.asksForSpeech('a.mp3', { ...on, pdfWithMarkitdown: true }), false, 'then every file needs it');
});

test('which way: a runner that was killed leaves no unfinished file, and no other file is touched', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markitdown-way-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'tmpabc.md.tmp'), 'of somebody else');
    const names = [];
    const half = (_in, out, { part }) => {
        names.push(part);
        fs.writeFileSync(path.join(path.dirname(out), part), 'half');
        throw new ProcessCancelledError();
    };
    for (const where of [{ environment: true, python: half }, { builtIn: half }]) {
        const { converter } = place(where);
        await assert.rejects(converter.convertFile('a.docx', path.join(dir, 'a.md'), PLAIN), { name: 'ProcessCancelledError' });
    }
    assert.deepEqual(fs.readdirSync(dir), ['tmpabc.md.tmp']);
    assert.equal(new Set(names).size, 2, 'a new name for each file');
});

test('which way: "Show Environment Info" says it in words', async () => {
    assert.match(await place().converter.describe(PLAIN), /No Python is needed/);
    assert.match(await place({ environment: true }).converter.describe(PLAIN), /Python, in the environment below/);
    assert.match(await place({ pythonPath: '/x' }).converter.describe(PLAIN), /markitdown\.pythonPath/);
    assert.match(await place({ node: 16 }).converter.describe(PLAIN), /does not run in this VS Code/);
});

/** The built-in way with a stand-in for the engine: it answers what ANSWER says. */
function engine(t, answer) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markitdown-built-in-'));
    fs.mkdirSync(path.join(dir, 'engine'));
    fs.writeFileSync(path.join(dir, 'engine', 'main.mjs'), `import fs from 'node:fs';
process.on('message', ({ id, args }) => {
    fs.writeFileSync(${JSON.stringify(path.join(dir, 'asked'))}, JSON.stringify({ args, memory: process.env.MARKITDOWN_MEMORY }));
    if (args.at(-2) === 'hangs.docx') { return; }
    process.send({ id, exitCode: 0, stdout: 'RESULT:' + ${JSON.stringify(JSON.stringify(answer))}, stderr: 'a word', memory: 1 });
});
process.send({ ready: true });`);
    const log = [];
    const own = new BuiltIn(dir, line => log.push(line));
    t.after(() => { own.dispose(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
    return { own, asked: () => JSON.parse(fs.readFileSync(path.join(dir, 'asked'), 'utf8')) };
}

test('built in: it gets the same words as Python, and a ceiling for its memory', { timeout: 20000 }, async t => {
    const { own, asked } = engine(t, { ok: true, chars: 7, warnings: ['one'] });
    const notes = [];
    const got = await own.convertFile('a.docx', '/x/a.md', { ...PLAIN, keepDataUris: true, pdfHeaders: false, part: '.p.tmp', note: n => notes.push(n) });
    assert.deepEqual(got, { chars: 7, warnings: ['one'], stderr: 'a word' });
    assert.deepEqual(asked().args, ['convert', '--keep-data-uris', '--pdf-drop-headers', '--no-clobber', '--part=.p.tmp', 'a.docx', '/x/a.md']);
    assert.equal(asked().memory, String(Math.min(4 * 1024 ** 3, Math.floor(os.totalmem() * 0.75))));
    assert.deepEqual(notes, ['Starting, this takes a few seconds the first time.', '']);
    notes.length = 0;
    await own.convertFile('b.docx', '/x/b.md', { ...PLAIN, note: n => notes.push(n) });
    assert.deepEqual(notes, [''], 'the second file does not wait');
    await assert.rejects(own.convertFile('hangs.docx', '/x/c.md', { ...PLAIN, timeoutMs: 1000 }), /Stopped after 1s.*conversionTimeoutSeconds/);
});

test('built in: a workbook that is too large says what to do, another file says what it says', { timeout: 20000 }, async t => {
    const { own } = engine(t, { ok: false, error_type: 'memory', error: 'Too much.' });
    for (const file of ['a.xlsx', 'a.XLS']) {
        await assert.rejects(own.convertFile(file, '/x/a.md', PLAIN), error => error.errorType === 'memory' && /Split it.*Rebuild Environment/.test(error.message));
    }
    await assert.rejects(own.convertFile('a.docx', '/x/a.md', PLAIN), { message: 'Too much.' });
});

test('built in: speech in a ZIP names the real reason', { timeout: 20000 }, async t => {
    const runner = fs.readFileSync(new URL('../python/markitdown_runner.py', import.meta.url), 'utf8');
    const off = /'(Speech is written down only when[^']*)'/.exec(runner)[1];
    const { own, asked } = engine(t, { ok: true, chars: 1, warnings: [`a.mp3: ${off}`] });
    const on = await own.convertFile('a.zip', '/x/a.md', { ...PLAIN, transcribeAudio: true });
    assert.deepEqual(on.warnings, ['a.mp3: Speech in a ZIP file is written down only with Python. Run "MarkItDown: Rebuild Environment".']);
    assert.ok(!asked().args.includes('--transcribe'), 'the engine has nothing to transcribe with');
    assert.deepEqual((await own.convertFile('a.zip', '/x/a.md', PLAIN)).warnings, [`a.mp3: ${off}`], 'with the setting off the advice is right');
});

test('built in: an engine that is not there is a start that failed', { timeout: 20000 }, async t => {
    const own = new BuiltIn(path.join(os.tmpdir(), 'nothing-here'), () => undefined);
    t.after(() => own.dispose());
    await assert.rejects(own.convertFile('a.docx', '/x/a.md', PLAIN), StartError);
});
