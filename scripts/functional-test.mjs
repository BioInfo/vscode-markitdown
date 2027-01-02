#!/usr/bin/env node
/**
 * CLI functional test harness for MarkItDown.
 *
 * Exercises the REAL conversion path the extension uses: it builds a Python
 * venv, installs the same pinned markitdown spec the extension installs, then
 * converts every fixture in test-files/fixtures/ through the shipped
 * python/markitdown_runner.py and asserts the output. No VS Code, no manual
 * steps. Exits non-zero if any expectation fails.
 *
 *   node scripts/functional-test.mjs            # build venv if needed, run
 *   MARKITDOWN_TEST_VENV=/path node ...         # reuse an existing venv
 *   node scripts/functional-test.mjs --keep     # keep venv between runs (default)
 *   node scripts/functional-test.mjs --only cells   # one test written in Python, with all it says
 *
 * Keep MARKITDOWN_SPEC in sync with src/python/environmentManager.ts.
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync, existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { EXPECT, check } from './expectations.mjs';

const require = createRequire(import.meta.url);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RUNNER = path.join(ROOT, 'python', 'markitdown_runner.py');
const FIXTURES = path.join(ROOT, 'test-files', 'fixtures');

// Mirror of the extension's install spec. Targeted extras (not [all]) so it
// resolves on modern Python (3.13/3.14); the >=0.1.6 floor blocks pip's silent
// backtrack to the weak 0.0.2 release.
const MARKITDOWN_SPEC =
  'markitdown[docx,pptx,xlsx,xls,pdf,outlook,audio-transcription]>=0.1.6,<0.2.0';

const NOT_FIXTURES = ['SOURCES.md'];

/** A type the extension offers without a test file, or a test file and its expectation not both there. */
function coverageGaps() {
  const { SUPPORTED_EXTENSIONS } = require('../out/formats.js');
  const files = readdirSync(FIXTURES).filter(f => !NOT_FIXTURES.includes(f) && !f.startsWith('.')).map(f => f.normalize('NFC'));
  const expected = Object.keys(EXPECT);
  const ext = f => path.extname(f).slice(1).toLowerCase();
  return [
    ...SUPPORTED_EXTENSIONS.filter(e => !files.some(f => ext(f) === e)).map(e => ({ fixture: `type ${e}`, detail: 'offered, but no test file' })),
    ...files.filter(f => !expected.includes(f)).map(f => ({ fixture: f, detail: 'test file without an expectation' })),
    ...expected.filter(f => !files.includes(f)).map(f => ({ fixture: f, detail: 'fixture missing' })),
  ].map(g => ({ ...g, ok: false }));
}

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf-8', ...opts });
}

// Same preference as the extension: a Python every dependency has wheels
// for, before a newer one (onnxruntime had no cp315 wheel at 1.32.0).
function findPython() {
  const { parsePythonVersion, rankByWheels } = require('../out/python/pythonVersion.js');
  const names = ['python3', 'python'];
  for (let m = 16; m >= 10; m--) names.push(`python3.${m}`);
  const probes = names.map(cmd => {
    const r = run(cmd, ['--version']);
    return { cmd, version: r.status === 0 ? parsePythonVersion(r.stdout + r.stderr) : null };
  });
  return rankByWheels(probes, p => p.version)[0]?.cmd ?? null;
}

function venvPython(venv) {
  return process.platform === 'win32'
    ? path.join(venv, 'Scripts', 'python.exe')
    : path.join(venv, 'bin', 'python');
}

function setupVenv() {
  if (process.env.MARKITDOWN_TEST_VENV) {
    const py = venvPython(process.env.MARKITDOWN_TEST_VENV);
    if (!existsSync(py)) {
      fail(`MARKITDOWN_TEST_VENV set but no python at ${py}`);
    }
    return py;
  }

  const venv = path.join(ROOT, '.test-venv');
  const py = venvPython(venv);
  // Like the extension: uv on PATH builds on the pinned Python, else pip.
  const { UV_PYTHON } = require('../out/python/pythonVersion.js');
  const uv = run('uv', ['--version']).status === 0 ? 'uv' : null;

  if (!existsSync(py)) {
    console.log(`• creating venv (.test-venv)${uv ? ` with uv, Python ${UV_PYTHON}` : ''}…`);
    let r;
    if (uv) {
      r = run(uv, ['venv', '--seed', '--python', UV_PYTHON, venv]);
    } else {
      const sysPython = findPython();
      if (!sysPython) fail('No Python 3.10+ found on PATH (run npm run compile first).');
      r = run(sysPython, ['-m', 'venv', venv]);
    }
    if (r.status !== 0) fail(`venv creation failed:\n${r.stderr}`);
  }

  const install = (...what) => (uv
    ? run(uv, ['pip', 'install', '--upgrade', '--python', py, ...what], { stdio: ['ignore', 'inherit', 'inherit'] })
    : run(py, ['-m', 'pip', 'install', '--upgrade', ...what], { stdio: ['ignore', 'inherit', 'inherit'] }));

  // Always run the same check the extension runs; install only if it fails.
  const check = run(py, [RUNNER, 'check']);
  if (check.status === 0) {
    console.log(`• markitdown ${check.stdout.trim()} present, skipping install`);
  } else {
    console.log(`• installing ${MARKITDOWN_SPEC} (first run, may take a minute)…`);
    const inst = install(MARKITDOWN_SPEC);
    if (inst.status !== 0) fail('install failed (see output above).');
    const recheck = run(py, [RUNNER, 'check']);
    if (recheck.status !== 0) fail(`post-install check failed:\n${recheck.stderr}`);
    console.log(`• markitdown ${recheck.stdout.trim()} installed`);
  }
  const liteparse = /LITEPARSE_SPEC = '([^']+)'/.exec(readFileSync(path.join(ROOT, 'src/python/environmentManager.ts'), 'utf-8'))[1];
  if (!run(py, [RUNNER, 'check']).stdout.includes(`LiteParse ${liteparse.split('==')[1]}`)) {
    if (install('--only-binary', 'liteparse', liteparse).status !== 0) fail('LiteParse was not installed (see output above).');
  }
  return py;
}

function fail(msg) {
  console.error(`\n✖ ${msg}`);
  process.exit(1);
}

function main() {
  if (!existsSync(RUNNER)) fail(`runner not found: ${RUNNER}`);
  if (!existsSync(FIXTURES)) fail(`fixtures not found: ${FIXTURES}`);

  const py = setupVenv();
  const tmp = mkdtempSync(path.join(tmpdir(), 'mid-fn-'));
  const only = process.argv.indexOf('--only');
  if (only > 0) {
    const script = path.join(__dirname, `${process.argv[only + 1]}-test.py`);
    if (!existsSync(script)) fail(`no such test: ${script}`);
    const r = run(py, [script, RUNNER, tmp], { stdio: ['ignore', 'pipe', 'inherit'] });
    if (r.stdout.trim()) console.log(r.stdout.trim());
    process.exit(r.status === 0 && r.stdout.trim().endsWith('ok') ? 0 : 1);
  }
  const results = [];

  results.push(...coverageGaps());

  for (const [fixture, expect] of Object.entries(EXPECT)) {
    const input = path.join(FIXTURES, fixture);
    if (!existsSync(input)) continue; // reported as a gap
    const output = path.join(tmp, fixture + '.md');
    const r = run(py, [RUNNER, 'convert', input, output]);
    const answer = (r.stdout.match(/^RESULT:.*$/m) || [''])[0];
    const text = existsSync(output) ? readFileSync(output, 'utf-8') : null;
    const chars = parseInt((r.stdout.match(/CHARS:(\d+)/) || [])[1] ?? '-1', 10);

    let wrong = check(fixture, text, answer);
    // The exit code and the count the extension reads have to agree with the file.
    if (!wrong && expect.knownFailure && r.status !== 1) wrong = `the known failure, but exit ${r.status}`;
    if (!wrong && !expect.knownFailure && !expect.nothing) {
      if (r.status !== 0) wrong = `convert exited ${r.status}: ${r.stderr.trim()}`;
      else if (chars <= 0) wrong = `reported ${chars} chars`;
    }
    const good = expect.knownFailure ? `KNOWN FAILURE: ${answer && JSON.parse(answer.slice(7)).error}`
      : expect.nothing ? 'no file, and says why'
      : `${chars} chars, content as expected${expect.lost ? ' (known: some is lost)' : ''}`;
    results.push({ fixture, ok: !wrong, known: !wrong && !!expect.knownFailure, detail: wrong ?? good });
  }

  // Tests written in Python: each gets the runner and a folder of its own, and prints "ok" at the end.
  for (const script of readdirSync(__dirname).filter(f => f.endsWith('-test.py'))) {
    const r = run(py, [path.join(__dirname, script), RUNNER, mkdtempSync(path.join(tmp, 'py-'))]);
    const ok = r.status === 0 && r.stdout.trim().endsWith('ok');
    results.push({ fixture: script, ok, detail: ok ? 'ok' : (r.stdout.match(/^WRONG.*/gm)?.slice(0, 6).join(' | ') || (r.stderr || r.stdout).trim().split('\n').slice(-1)[0]) });
  }

  // What we bring along, built by `npm run engine`.
  for (const script of ['engine-parts-test.mjs', 'engine-test.mjs']) {
    const r = run(process.execPath, [path.join(__dirname, script), py, tmp]);
    const ok = r.status === 0 && r.stdout.trim().endsWith('ok');
    const wrong = r.stdout.split('\n').filter(line => line.startsWith('WRONG'));
    results.push({ fixture: script, ok, detail: ok ? 'ok' : (wrong.slice(0, 4).join(' | ') || r.stderr.slice(-400)) });
  }

  {
    const r = run(process.execPath, [path.join(__dirname, 'real-python-test.mjs')]);
    const said = r.stdout.trim();
    const ok = r.status === 0 && /^(ok|not tried.*)$/.test(said);
    results.push({ fixture: 'real-python-test.mjs', ok, detail: ok ? said : (r.stderr || said).trim().split('\n').slice(-1)[0] });
  }

  // Runner contract: a fake Office/PDF file is rejected as corrupt (not
  // "converted" by the plain-text fallback), and --no-clobber never overwrites.
  for (const [name, body] of [['fake.docx', 'not a zip'], ['fake.pdf', 'no header']]) {
    const input = path.join(tmp, name);
    writeFileSync(input, body);
    const r = run(py, ['-I', RUNNER, 'convert', input, input + '.md']);
    const corrupt = r.status === 1 && /RESULT:.*"error_type": "corrupt"/.test(r.stdout);
    results.push({ fixture: name, ok: corrupt, detail: corrupt ? 'rejected as corrupt' : `exit ${r.status}: ${r.stdout.trim()}` });
  }
  {
    const input = path.join(FIXTURES, 'plain.docx');
    const output = path.join(tmp, 'existing.md');
    writeFileSync(output, 'KEEP');
    const r = run(py, ['-I', RUNNER, 'convert', '--no-clobber', input, output]);
    const kept = r.status === 1 && readFileSync(output, 'utf-8') === 'KEEP' && /"error_type": "exists"/.test(r.stdout);
    results.push({ fixture: 'no-clobber', ok: kept, detail: kept ? 'existing file kept' : `exit ${r.status}, file now: ${readFileSync(output, 'utf-8').slice(0, 20)}` });
  }

  console.log('\n── Functional results ──');
  let failed = 0;
  for (const r of results) {
    console.log(`  ${r.known ? '!' : r.ok ? '✓' : '✗'} ${r.fixture.padEnd(22)} ${r.detail}`);
    if (!r.ok) failed++;
  }
  const known = results.filter(r => r.known).length;
  console.log(`\n${results.length - failed - known}/${results.length} passed${known ? `, ${known} known failure(s)` : ''}`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
