// MD-24: the process of our own that stays between files. unit-test.mjs loads this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChildProcess, spawn } from 'node:child_process';
import { getEventListeners } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const engine = name => new URL(`../engine/${name}`, import.meta.url).href;
const MB = 1024 * 1024;
const pause = ms => new Promise(done => setTimeout(done, ms));

function alive(pid) {
    try { process.kill(pid, 0); return true; } catch { return false; }
}

async function until(what, look, ms = 5000) {
    for (const start = Date.now(); !look(); await pause(20)) {
        assert.ok(Date.now() - start < ms, `${what}: not within ${ms} ms`);
    }
}

// Stands in for the converter. "block" holds the thread as a conversion does, so it hears nothing, not even SIGTERM's handler.
const CHILD = `
import fs from 'node:fs';
import os from 'node:os';
import { Worker } from 'node:worker_threads';
if (process.env.WATCH) { new Worker(new URL(process.env.WATCH), { workerData: process.ppid }).unref(); }
process.on('SIGTERM', () => {});
const note = text => fs.appendFileSync(process.env.NOTES, text + '\\n');
note('start ' + process.pid);
if (process.env.BROKEN && !fs.existsSync(process.env.BROKEN)) { fs.writeFileSync(process.env.BROKEN, ''); console.error('no such engine'); process.exit(3); }
const block = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
let busy = false;
process.on('message', async ({ id, args: [what, value] }) => {
    if (busy) { note('TWO AT ONCE'); }
    busy = true;
    note('job ' + what + ' ' + (value ?? ''));
    let stdout = String(process.pid), memory = ${MB};
    if (what === 'block') { block(Number(value)); }
    if (what === 'slow') { await new Promise(done => setTimeout(done, Number(value))); }
    if (what === 'priority') { stdout = String(os.getPriority()); }
    if (what === 'env') { stdout = JSON.stringify(process.env); }
    if (what === 'big') { memory = Number(value); }
    if (what === 'die') { fs.writeSync(2, 'out of luck'); process.exit(7); }
    if (what === 'killed') { process.kill(process.pid, 'SIGKILL'); block(5000); }
    busy = false;
    process.send({ id, exitCode: what === 'fails' ? 1 : 0, stdout, stderr: 'a word', memory }, () => {
        if (what === 'deaf') { process.disconnect(); setTimeout(() => block(15000), 50); }
    });
});
process.send({ ready: true });
`;

function place(t, { env = {}, idleMs = 60000, restartAboveBytes = 100 * MB } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markitdown-own-'));
    const notes = path.join(dir, 'notes'), entry = path.join(dir, 'child.mjs');
    fs.writeFileSync(notes, '');
    fs.writeFileSync(entry, CHILD);
    const { OwnProcess } = require('../out/python/ownProcess.js');
    const own = new OwnProcess({ entry, env: { NOTES: notes, ...env }, idleMs, restartAboveBytes });
    const read = () => fs.readFileSync(notes, 'utf8').trim().split('\n').filter(Boolean);
    const starts = () => read().filter(line => line.startsWith('start')).map(line => Number(line.slice(6)));
    t.after(() => {
        own.dispose();
        for (const pid of starts()) { if (alive(pid)) { process.kill(pid, 'SIGKILL'); } }
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    return { dir, entry, notes, own, read, starts, run: (args, options = {}) => own.run(args, { timeoutMs: 20000, ...options }) };
}

test('own process: nothing starts before the first job, and two jobs use one process', { timeout: 20000 }, async t => {
    const p = place(t);
    await pause(200);
    assert.deepEqual(p.starts(), [], 'not before it is needed');
    const first = await p.run(['hello']);
    assert.deepEqual({ ...first, stdout: '' }, { exitCode: 0, signal: null, stdout: '', stderr: 'a word' });
    assert.equal((await p.run(['fails'])).exitCode, 1, 'a failed conversion is an answer');
    assert.deepEqual(p.starts(), [Number(first.stdout)]);
});

test('own process: jobs sent at once run one after the other, in order', { timeout: 20000 }, async t => {
    const p = place(t);
    await Promise.all([p.run(['slow', '300']), p.run(['slow', '50']), p.run(['hello', 'last'])]);
    assert.deepEqual(p.read().slice(1), ['job slow 300', 'job slow 50', 'job hello last']);
    assert.equal(p.starts().length, 1);
});

test('own process: it gets no PATH and no NODE_OPTIONS', { timeout: 20000 }, async t => {
    const before = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = '--no-warnings';
    t.after(() => { if (before === undefined) { delete process.env.NODE_OPTIONS; } else { process.env.NODE_OPTIONS = before; } });
    const p = place(t, { env: { MINE: 'yes' } });
    const env = JSON.parse((await p.run(['env'])).stdout);
    assert.equal((await p.run(['priority'])).stdout, String(os.constants.priority.PRIORITY_BELOW_NORMAL), 'the editor goes first');
    assert.equal(env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(env.MARKITDOWN_PARENT, String(process.pid), 'it can ask whether we are still there');
    assert.equal(env.MINE, 'yes');
    // Windows gives every program a PATH, also one that was started without.
    const none = process.platform === 'win32' ? /^(node_options|home)$/i : /^(path|node_options|home)$/i;
    assert.deepEqual(Object.keys(env).filter(name => none.test(name)), []);
});

test('own process: Cancel ends a job that blocks, and the next one gets a new process', { timeout: 20000 }, async t => {
    const p = place(t);
    const press = new AbortController();
    const job = p.run(['block', '15000'], { signal: press.signal });
    await until('the job', () => p.read().includes('job block 15000'));
    const [pid] = p.starts();
    const pressed = Date.now();
    let goneAtAnswer;
    const answer = job.catch(error => { goneAtAnswer = !alive(pid); throw error; });
    press.abort();
    await assert.rejects(answer, { name: 'ProcessCancelledError' });
    assert.ok(Date.now() - pressed < 2000, 'at once');
    assert.equal(goneAtAnswer, true, 'the answer comes when it has ended');
    assert.notEqual(Number((await p.run(['hello'])).stdout), pid);
});

test('own process: Cancel of a waiting job leaves the running one alone', { timeout: 20000 }, async t => {
    const p = place(t);
    const press = new AbortController();
    const running = p.run(['slow', '600']);
    const waiting = p.run(['hello', 'never'], { signal: press.signal });
    await until('the job', () => p.read().includes('job slow 600'));
    press.abort();
    await assert.rejects(waiting, { name: 'ProcessCancelledError' });
    assert.equal((await running).exitCode, 0);
    await p.run(['hello', 'after']);
    assert.ok(!p.read().includes('job hello never'));
    assert.equal(p.starts().length, 1);
    await assert.rejects(p.run(['hello', 'late'], { signal: press.signal }), { name: 'ProcessCancelledError' });
});

test('own process: Cancel in the moment a file is done does not cancel the next one', { timeout: 20000 }, async t => {
    const p = place(t);
    await p.run(['hello']);
    const press = new AbortController();
    const job = assert.rejects(p.run(['hello', 'cancelled'], { signal: press.signal }), { name: 'ProcessCancelledError' });
    const next = p.run(['hello', 'next']);
    for (const end = Date.now() + 500; Date.now() < end;) { /* the answer is there, and nobody has read it */ }
    press.abort();
    await job;
    assert.equal((await next).exitCode, 0);
});

test('own process: Cancel answers also when the process does not end', { timeout: 30000 }, async t => {
    const p = place(t);
    const press = new AbortController();
    const job = assert.rejects(p.run(['block', '15000'], { signal: press.signal }), { name: 'ProcessCancelledError' });
    await until('the job', () => p.read().includes('job block 15000'));
    const [pid] = p.starts();
    const { kill } = ChildProcess.prototype;
    ChildProcess.prototype.kill = () => true; // as on a network drive that is gone
    t.after(() => { ChildProcess.prototype.kill = kill; });
    const pressed = Date.now();
    press.abort();
    await job;
    ChildProcess.prototype.kill = kill;
    assert.ok(Date.now() - pressed < 8000, 'within seconds');
    assert.notEqual(Number((await p.run(['hello'])).stdout), pid, 'the next file gets a new one');
});

test('own process: a signal is let go when its job is done', { timeout: 20000 }, async t => {
    const p = place(t);
    const press = new AbortController();
    for (let i = 0; i < 3; i++) { await p.run(['hello'], { signal: press.signal }); }
    assert.equal(getEventListeners(press.signal, 'abort').length, 0, 'a folder has one signal for all its files');
});

test('own process: one that no longer hears us is ended', { timeout: 20000 }, async t => {
    const p = place(t);
    await p.run(['deaf']);
    await pause(200);
    const [pid] = p.starts();
    const asked = Date.now();
    await p.run(['hello']).catch(() => undefined);
    assert.ok(Date.now() - asked < 5000, 'an answer comes at once');
    await until('the end of the old process', () => !alive(pid));
    assert.equal((await p.run(['hello'])).exitCode, 0);
});

test('own process: the time limit ends a job that blocks, and waiting does not count', { timeout: 20000 }, async t => {
    const p = place(t);
    const first = p.run(['slow', '700']);
    const second = p.run(['slow', '700'], { timeoutMs: 1100 });
    assert.equal((await first).exitCode, 0);
    assert.equal((await second).exitCode, 0, 'its time starts when it is sent');
    const [pid] = p.starts();
    await assert.rejects(p.run(['block', '15000'], { timeoutMs: 300 }), { name: 'ProcessTimeoutError' });
    assert.equal(alive(pid), false);
    assert.equal((await p.run(['hello'])).exitCode, 0);
    assert.equal((await p.run(['slow', '200'], { timeoutMs: 9999999000 })).exitCode, 0, 'a very long limit is no limit of a millisecond');
});

test('own process: one that ends during a job gives an answer, and the next job works', { timeout: 20000 }, async t => {
    const p = place(t);
    const died = await p.run(['die']);
    assert.equal(died.exitCode, 7);
    assert.match(died.stderr, /out of luck/);
    const killed = await p.run(['killed']);
    if (process.platform !== 'win32') { assert.deepEqual([killed.exitCode, killed.signal], [-1, 'SIGKILL']); }
    assert.equal((await p.run(['hello'])).exitCode, 0);
    assert.equal(p.starts().length, 3);
});

test('own process: one that can not start says why, and the next job tries again', { timeout: 20000 }, async t => {
    const mark = path.join(os.tmpdir(), `markitdown-broken-${process.pid}-${Date.now()}`);
    t.after(() => fs.rmSync(mark, { force: true }));
    const p = place(t, { env: { BROKEN: mark } });
    await assert.rejects(p.run(['hello']), /no such engine/);
    assert.equal((await p.run(['hello'])).exitCode, 0);
});

test('own process: it ends when it holds too much memory, and only the next job starts a new one', { timeout: 20000 }, async t => {
    const p = place(t);
    await p.run(['big', String(100 * MB)]);
    await pause(300);
    const [pid] = p.starts();
    assert.equal(alive(pid), true, 'at the mark it stays');
    assert.equal((await p.run(['big', String(100 * MB + 1)])).exitCode, 0);
    await until('the end', () => !alive(pid));
    await pause(200);
    assert.equal(p.starts().length, 1);
    await Promise.all([p.run(['big', String(200 * MB)]), p.run(['hello'])]);
    assert.equal(p.starts().length, 3, 'a job that waited gets the new one');
});

test('own process: it ends after a while without work, never during a job', { timeout: 20000 }, async t => {
    const p = place(t, { idleMs: 400 });
    assert.equal((await p.run(['slow', '1000'])).exitCode, 0);
    const [pid] = p.starts();
    assert.equal(alive(pid), true);
    await until('the end', () => !alive(pid));
    assert.equal((await p.run(['hello'])).exitCode, 0);
});

test('own process: after dispose nothing is left and nothing starts', { timeout: 20000 }, async t => {
    const p = place(t);
    const jobs = [p.run(['block', '15000']), p.run(['hello'])].map(job => assert.rejects(job, { name: 'ProcessCancelledError' }));
    await until('the job', () => p.read().includes('job block 15000'));
    p.own.dispose();
    await Promise.all(jobs);
    await until('the end', () => !alive(p.starts()[0]));
    await assert.rejects(p.run(['hello']), { name: 'ProcessCancelledError' });
    await pause(200);
    assert.equal(p.starts().length, 1);
});

test('own process: a blocked one ends when the program that started it is killed', { timeout: 20000 }, async t => {
    const p = place(t);
    const starter = path.join(p.dir, 'starter.cjs');
    fs.writeFileSync(starter, `const { OwnProcess } = require(${JSON.stringify(require.resolve('../out/python/ownProcess.js'))});
new OwnProcess(${JSON.stringify({ entry: p.entry, env: { NOTES: p.notes, WATCH: engine('watch.mjs') }, idleMs: 60000, restartAboveBytes: 1e9 })}).run(['block', '15000'], { timeoutMs: 20000 });`);
    const program = spawn(process.execPath, [starter], { stdio: 'ignore' });
    await until('the job', () => p.read().includes('job block 15000'));
    const [pid] = p.starts();
    await pause(1200);
    assert.equal(alive(pid), true, 'while the program lives it stays');
    program.kill('SIGKILL');
    await until('the end', () => !alive(pid), 3000);
});

test('own process: a limit for the memory of WebAssembly', async t => {
    const grow = WebAssembly.Memory.prototype.grow;
    t.after(() => { WebAssembly.Memory.prototype.grow = grow; });
    const { limitMemory } = await import(engine('ceiling.mjs'));
    limitMemory(10 * 65536);
    const memory = new WebAssembly.Memory({ initial: 4, maximum: 100 });
    assert.equal(memory.grow(6), 4, 'up to the limit, with the answer of the real one');
    assert.equal(memory.buffer.byteLength, 10 * 65536);
    assert.throws(() => memory.grow(1), RangeError);
    assert.equal(memory.buffer.byteLength, 10 * 65536);
    assert.equal(memory.grow(0), 10);
});
