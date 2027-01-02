import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { randomUUID } from 'crypto';
import { ErrorHandler, EnvironmentError, ConversionError } from '../utils/errorHandler';
import {
    parsePythonVersion, isSupportedPython, supportedRange, rankByWheels, hasKnownWheels, installFailure, whyNoPackages,
    thisSystem, parseSystem, System, SYSTEM_QUERY, UV_PYTHON,
} from './pythonVersion';
import { runProcess, ProcessResult, ProcessTimeoutError, ProcessCancelledError } from './process';
import { ConversionOptions, ConversionResult, convertArgs, howItEnded, readLine, resultLine, stoppedAfter, toAbortSignal, withoutResult } from './runner';

/**
 * markitdown install spec.
 *
 * Targeted extras (NOT `[all]`) so it resolves on modern Python (3.13/3.14):
 * `[all]` pulls youtube/azure extras whose pins are ResolutionImpossible there,
 * and an unpinned `markitdown[all]` lets pip silently backtrack to the ancient
 * 0.0.2 release, whose DOCX handling fails on documents with embedded graphics
 * (the cause of the early "half my docx files fail" reports).
 *
 * The `>=0.1.6` floor blocks that backtrack; `<0.2.0` avoids unvetted majors.
 * Keep in sync with scripts/functional-test.mjs and python/markitdown_runner.py.
 */
const MARKITDOWN_SPEC =
    'markitdown[docx,pptx,xlsx,xls,pdf,outlook,audio-transcription]>=0.1.6,<0.2.0';

/**
 * Reads the text of PDFs. Installed on its own, because some systems have no
 * package for it, and there markitdown reads PDFs too. The version is the one
 * python/pdf_engine.py was written for; scripts/functional-test.mjs reads it here.
 */
const LITEPARSE_SPEC = 'liteparse==2.26.0';

/**
 * Written into the venv after a successful install. When it differs (a new
 * spec, or an environment built by an older extension) the next run builds a
 * new environment beside it, so existing users get markitdown fixes.
 */
const ENV_STAMP = `${MARKITDOWN_SPEC} | ${LITEPARSE_SPEC} | env-v2`;
const STAMP_FILE = '.markitdown-stamp';
/** Beside the stamp when LiteParse could not be installed: a new build tries again after some weeks. */
const NO_LITEPARSE_FILE = '.markitdown-no-liteparse';
const NO_LITEPARSE_MS = 30 * 24 * 3600 * 1000;

const INSTALL_TIMEOUT_MS = 15 * 60 * 1000;
const VERSION_TIMEOUT_MS = 15000;
/** An object, so that tests can shorten them. */
export const TIMEOUTS = {
    createVenv: 120000,
    check: 60000,
    /** The first start compiles every module, often under a virus scanner. */
    firstCheck: 5 * 60 * 1000,
    /** An old lock time stands still this long while this window watches it, then it is stale. */
    lockWatch: 45000,
};
const LOCK_STALE_MS = 5 * 60 * 1000; // owner.json is refreshed every 30s while held
const LOCK_HEARTBEAT_MS = 30000;
const LOCK_WAIT_MS = 20 * 60 * 1000;

/** The one environment of 0.4.x, and the one in use until ACTIVE_FILE names another. */
const LEGACY_VENV = 'markitdown-venv';
const ACTIVE_FILE = 'active-environment';
const VENV_FOLDER = /^(markitdown-venv|venv-[a-z0-9]+)(\.old)?$/;
/** Holds one file for each conversion that runs from this environment. */
const IN_USE_DIR = '.in-use';
const IN_USE_MAX_MS = 24 * 60 * 60 * 1000;
/** Written beside a folder while a window builds it, so no clean-up takes it away. */
const BUILDING_PREFIX = 'building-';
/** Windows with 0.4.x still open leave no such file, so its environment stays this long after the switch. */
const LEGACY_GRACE_MS = 60 * 60 * 1000;

/** An interpreter invocation: the program plus any leading args (`py -3.12`). */
interface PythonCommand {
    cmd: string;
    args: string[];
}

const describe = (c: PythonCommand) => [c.cmd, ...c.args].join(' ');

type Progress = vscode.Progress<{ message?: string; increment?: number }>;

interface Probe {
    candidate: PythonCommand;
    version: [number, number] | null;
    system: System;
}

/** What owner.json of the environment lock holds. */
interface LockOwner {
    pid: number;
    /** Absent in the locks 0.5.1 wrote. */
    host?: string;
    /** Absent in the locks 0.5.1 wrote. */
    id?: string;
    time: number;
}

/** What the look at the lock found. `watch`: the owner whose time stands still would have to be watched (TIMEOUTS.lockWatch). */
type LockLook = { state: 'held'; watch: LockOwner | null } | { state: 'gone' } | { state: 'stale'; owner: LockOwner | null };

/** `slow` is no answer in time, which says nothing about the environment. */
type Check = 'works' | 'slow' | 'broken';

/** The environment lock belongs to another window, and the caller did not want to wait. */
class LockHeldError extends Error {}

/** The package index was out of reach, which is the same for every interpreter. */
class NetworkError extends EnvironmentError {}

const NETWORK_HELP = 'Connect to the internet and try again. Behind a company proxy, set VS Code\'s "http.proxy", or "markitdown.pipIndexUrl" for your own index.';

/** What to use instead when a Python, or the lack of one, stops the setup. */
function elsewhere(): string {
    const here = thisSystem();
    if (here.musl) { return 'Use a system or container based on Debian, Ubuntu or Fedora.'; }
    if (whyNoPackages(here)) { return 'MarkItDown cannot convert files on this computer.'; }
    const bits = here.os === 'win32' ? '64-bit ' : '';
    return `Install ${bits}Python ${supportedRange(here)}, or uv, which brings its own Python (https://docs.astral.sh/uv/).`;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class PythonEnvironmentManager {
    private readonly storageDir: string;
    private readonly runnerPath: string;
    private readonly lockPath: string;
    private readonly activePath: string;
    /** An update failed in this window and the environment from before it still works. */
    private keepOld = false;
    private uses = 0;

    constructor(context: vscode.ExtensionContext, private readonly errorHandler: ErrorHandler) {
        this.storageDir = context.globalStorageUri.fsPath;
        this.runnerPath = path.join(context.extensionPath, 'python', 'markitdown_runner.py');
        this.lockPath = path.join(this.storageDir, 'markitdown-venv.lock');
        this.activePath = path.join(this.storageDir, ACTIVE_FILE);
    }

    // ---------------------------------------------------------------- public

    public async initialize(progress?: Progress, token?: vscode.CancellationToken): Promise<void> {
        await fs.promises.mkdir(this.storageDir, { recursive: true });
        const abort = toAbortSignal(token);
        try {
            progress?.report({ message: 'Checking the environment…' });
            // Fast path: a healthy, current environment needs no lock.
            if (!await this.isReady(abort.signal)) {
                await this.withLock(progress, token, async () => {
                    if (await this.isReady(abort.signal)) {
                        return; // another window finished it while we waited
                    }
                    await this.buildEnvironment(progress, token);
                });
            }
            if (abort.signal?.aborted) { throw new ProcessCancelledError(); }
        } finally {
            abort.dispose();
        }
        void this.removeUnused();
    }

    /** Build a new environment and switch to it. The present one stays in use if that fails. */
    public async rebuild(progress?: Progress, token?: vscode.CancellationToken): Promise<void> {
        await fs.promises.mkdir(this.storageDir, { recursive: true });
        await this.withLock(progress, token, async () => {
            this.log('Rebuilding the environment on request');
            await this.buildEnvironment(progress, token, true);
        });
        void this.removeUnused();
    }

    /** Human-readable description of the environment, for the info command. */
    public async describeEnvironment(): Promise<string> {
        // Commands run with this as cwd; without it every spawn fails with ENOENT.
        await fs.promises.mkdir(this.storageDir, { recursive: true });
        const lines: string[] = [];
        const venv = await this.activeVenv();
        const venvPython = this.venvPython(venv);
        lines.push(`Environment: ${venv}`);
        if (!fs.existsSync(venvPython)) {
            lines.push(fs.existsSync(venv)
                ? 'Status: its Python was removed (a new environment is built when a file needs Python)'
                : 'Status: not built (only files that need Python use one)');
        } else {
            const version = await this.queryVersion({ cmd: venvPython, args: [] }).catch(() => null);
            lines.push(`Python: ${version ? version.join('.') : 'did not run'}`);
            const check = await this.runPython(venvPython, [this.runnerPath, 'check'], TIMEOUTS.check).catch(() => null);
            lines.push(`markitdown: ${check?.exitCode === 0 ? check.stdout.trim() : 'not working'}`);
            lines.push(`Stamp current: ${(await this.readStamp(venv)) === ENV_STAMP ? 'yes' : 'no (a new one is built when a file needs Python)'}`);
        }
        const uv = await this.findUv();
        lines.push(`uv: ${uv ?? 'not found (installs use pip)'}`);
        const configured = this.setting<string>('pythonPath', '').trim();
        lines.push(`markitdown.pythonPath: ${configured || '(search PATH)'}`);
        return lines.join('\n');
    }

    public async convertFile(inputPath: string, outputPath: string, opts: ConversionOptions): Promise<ConversionResult> {
        const result = await this.runConverter(inputPath, outputPath, opts);
        const type = path.extname(inputPath).toLowerCase();
        if (resultLine(result) || opts.pdfWithMarkitdown || opts.token?.isCancellationRequested || !['.pdf', '.zip'].includes(type)) {
            return this.readResult(result);
        }
        // A crash in LiteParse's own code ends the whole process, and Python can't catch it.
        this.log(`${path.basename(inputPath)}: the converter stopped without a result (${howItEnded(result)}). Trying again with markitdown for PDFs. stderr:\n${result.stderr}`);
        const again = await this.readResult(await this.runConverter(inputPath, outputPath, { ...opts, pdfWithMarkitdown: true }));
        const why = type === '.pdf'
            ? 'LiteParse could not read this PDF, so markitdown did. Compare the Markdown with the PDF.'
            : 'LiteParse could not read a PDF in this ZIP file, so markitdown read them all. Compare the Markdown with the PDFs.';
        return { ...again, warnings: [why, ...again.warnings] };
    }

    private async runConverter(inputPath: string, outputPath: string, opts: ConversionOptions): Promise<ProcessResult> {
        const args = [this.runnerPath, ...convertArgs(inputPath, outputPath, opts)];

        const abort = toAbortSignal(opts.token);
        try {
            return await this.usingActive(python => this.runPython(python, args, opts.timeoutMs, abort.signal));
        } catch (error) {
            if (error instanceof ProcessTimeoutError) {
                throw stoppedAfter(opts.timeoutMs);
            }
            throw error;
        } finally {
            abort.dispose();
        }
    }

    private async readResult(result: ProcessResult): Promise<ConversionResult> {
        const line = resultLine(result);
        if (!line) {
            this.log(`Converter produced no result (${howItEnded(result)}). stderr:\n${result.stderr}`);
            await this.throwIfBroken();
            throw withoutResult(result);
        }
        try {
            return readLine(line, result.stderr);
        } catch (error) {
            // Also a file's own text can hold these words, so `check` decides.
            if (error instanceof ConversionError
                && (error.errorType === 'missing_dependency' || /No module named|cannot import name|DLL load failed/i.test(error.message))) {
                await this.throwIfBroken();
            }
            throw error;
        }
    }

    // ------------------------------------------------------------ readiness

    /** The active environment carries the current stamp. Starts no program. */
    public async hasEnvironment(): Promise<boolean> {
        const venv = await this.activeVenv();
        if (!fs.existsSync(this.venvPython(venv))) { return false; }
        return this.keepOld || ((await this.readStamp(venv)) === ENV_STAMP && !await this.liteparseIsDue(venv));
    }

    /** The active environment passes `check`, or is too slow to say. */
    public async works(signal?: AbortSignal): Promise<boolean> {
        const works = (await this.check(await this.activeVenv(), signal)) !== 'broken';
        if (works) { void this.removeUnused(); }
        return works;
    }

    private async isReady(signal?: AbortSignal): Promise<boolean> {
        return await this.hasEnvironment() && (await this.check(await this.activeVenv(), signal)) !== 'broken';
    }

    private async check(venv: string, signal?: AbortSignal): Promise<Check> {
        try {
            const check = await this.runPython(this.venvPython(venv), [this.runnerPath, 'check'], TIMEOUTS.check, signal);
            if (check.exitCode === 0) { return 'works'; }
            this.log(`The environment does not work (exit code ${check.exitCode}): ${lastLines(check.stderr)}`);
            return 'broken';
        } catch (error) {
            if (error instanceof ProcessCancelledError) { throw error; } // Cancel is not "broken"
            this.log(`Checking the environment: ${error instanceof Error ? error.message : error}`);
            return error instanceof ProcessTimeoutError ? 'slow' : 'broken';
        }
    }

    /** After a conversion that failed oddly: an environment error makes the next one build again. */
    private async throwIfBroken(): Promise<void> {
        if ((await this.check(await this.activeVenv())) === 'broken') {
            throw new EnvironmentError('The MarkItDown Python environment no longer works.',
                'It is built again on the next conversion. Details are in the MarkItDown output channel.');
        }
    }

    // -------------------------------------------------------------- folders

    /** The environment in use. Read each time: another window may have switched it. */
    private async activeVenv(): Promise<string> {
        const name = await fs.promises.readFile(this.activePath, 'utf-8').then(s => s.trim(), () => '');
        return path.join(this.storageDir, VENV_FOLDER.test(name) ? name : LEGACY_VENV);
    }

    /** Point every window at a finished environment. */
    private async activate(venv: string): Promise<void> {
        const next = `${this.activePath}.${process.pid}`;
        await fs.promises.writeFile(next, path.basename(venv), 'utf-8');
        for (let attempt = 1; ; attempt++) {
            try {
                await fs.promises.rename(next, this.activePath);
                return;
            } catch (error) {
                // On Windows a virus scanner can hold the file for a moment.
                if (attempt === 5) {
                    await fs.promises.rm(next, { force: true }).catch(() => undefined);
                    throw error;
                }
                await sleep(200);
            }
        }
    }

    /**
     * A folder for a new environment. Before the folder is made, a `building-`
     * mark goes beside it in the storage folder, so that two windows never get
     * one name: only EEXIST means the next millisecond; any other error, such
     * as a full disk, ends the build with that error. The name stays no longer
     * than markitdown-venv, because Windows limits the length of a path. A
     * mark is written only with `withMark`: the `.old` name of a clean-up must
     * NOT get one, or each clean-up leaves a living one behind.
     */
    private async newVenv(withMark = true): Promise<string> {
        let ms = Date.now();
        for (;;) {
            const name = `venv-${ms.toString(36)}`;
            const venv = path.join(this.storageDir, name);
            if (!withMark) { return venv; }
            const mark = path.join(this.storageDir, `${BUILDING_PREFIX}${name}`);
            try {
                await fs.promises.writeFile(mark, JSON.stringify({ pid: process.pid, host: os.hostname(), time: ms }), { flag: 'wx' });
            } catch (error: any) {
                if (error?.code !== 'EEXIST') { throw error; }
                ms += 1; // another window got this name: the next millisecond
                continue;
            }
            if (!fs.existsSync(venv)) { return venv; }
            // A build that ended before left its folder under this name. The
            // folder stays (it may still hold an environment); only the mark
            // goes, and the next millisecond is tried.
            await fs.promises.rm(mark, { force: true }).catch(() => undefined);
            ms += 1;
        }
    }

    /** The mark of a build goes when the build has ended: after activate, or after a failed folder was removed. */
    private async dropMark(venv: string): Promise<void> {
        await fs.promises.rm(path.join(this.storageDir, `${BUILDING_PREFIX}${path.basename(venv)}`), { force: true })
            .catch(() => undefined);
    }

    /**
     * A `building-` mark counts while its process lives on this host, or on
     * another host, and is younger than IN_USE_MAX_MS; one that can't be read
     * is being written and counts. A mark that is not there counts for nothing.
     */
    private async markCounts(mark: string): Promise<boolean> {
        let raw: string;
        try {
            raw = await fs.promises.readFile(mark, 'utf-8');
        } catch (error: any) {
            return error?.code !== 'ENOENT'; // no mark: nothing; one that cannot be read: being written
        }
        let m: { pid?: number; host?: string; time?: number };
        try {
            m = JSON.parse(raw);
        } catch {
            // Being written right now, or left empty by a full disk: then it counts no longer than any other.
            const stat = await fs.promises.stat(mark).catch(() => null);
            return stat !== null && Date.now() - stat.mtimeMs < IN_USE_MAX_MS;
        }
        const young = Date.now() - (m.time ?? 0) < IN_USE_MAX_MS;
        if (m.host !== os.hostname()) { return young; } // another host: its process number says nothing
        return young && isAlive(m.pid ?? -1);
    }

    /** Run something from the active environment, marked so that no window removes it meanwhile. */
    private async usingActive<T>(fn: (python: string) => Promise<T>): Promise<T> {
        for (;;) {
            const venv = await this.activeVenv();
            const mark = path.join(venv, IN_USE_DIR, `${process.pid}-${++this.uses}`);
            await fs.promises.mkdir(path.dirname(mark)).catch(() => undefined);
            await fs.promises.writeFile(mark, os.hostname()).catch(() => undefined);
            try {
                // Looked at again after the mark: a switch in between may have missed it.
                if (await this.activeVenv() === venv) {
                    return await fn(this.venvPython(venv));
                }
            } finally {
                await fs.promises.rm(mark, { force: true }).catch(() => undefined);
            }
        }
    }

    private async isInUse(venv: string): Promise<boolean> {
        if (path.basename(venv) === LEGACY_VENV) {
            const switched = await fs.promises.stat(this.activePath).catch(() => null);
            if (!switched || Date.now() - switched.mtimeMs < LEGACY_GRACE_MS) { return true; }
        }
        const dir = path.join(venv, IN_USE_DIR);
        for (const name of await fs.promises.readdir(dir).catch(() => [] as string[])) {
            const mark = path.join(dir, name);
            const stat = await fs.promises.stat(mark).catch(() => null);
            if (!stat || Date.now() - stat.mtimeMs > IN_USE_MAX_MS) { continue; }
            const host = await fs.promises.readFile(mark, 'utf-8').catch(() => '');
            if (host !== os.hostname() || isAlive(parseInt(name, 10))) { return true; }
        }
        return false;
    }

    /** Give back the disk space of environments nobody uses. Never fails: what stays is tried again in the next window. */
    private async removeUnused(): Promise<void> {
        try {
            const unused = async () => {
                const active = path.basename(await this.activeVenv());
                return (await fs.promises.readdir(this.storageDir)).filter(n => VENV_FOLDER.test(n) && n !== active);
            };
            const names = await fs.promises.readdir(this.storageDir);
            if (!names.some(n => n.startsWith(BUILDING_PREFIX)) && (await unused()).length === 0) { return; }
            const doomed: string[] = [];
            // Under the lock, because a folder that another window is building looks unused too.
            await this.withLock(undefined, undefined, async () => {
                for (const name of await unused()) {
                    const venv = path.join(this.storageDir, name);
                    // Right before each rename, in this order: is it being built, is it in use, is it the active
                    // one now? The mark comes first, because a build makes its folder active before it takes
                    // the mark away.
                    if (await this.markCounts(path.join(this.storageDir, `${BUILDING_PREFIX}${name}`))) { continue; }
                    if (name.endsWith('.old')) { doomed.push(venv); continue; }
                    if (await this.isInUse(venv)) { continue; }
                    if (path.basename(await this.activeVenv()) === name) { continue; }
                    // Renamed first: Windows refuses that while a Python runs from it, and then the folder stays whole.
                    const old = `${await this.newVenv(false)}${doomed.length}.old`;
                    await fs.promises.rename(venv, old).then(() => doomed.push(old), () => undefined);
                }
                // A dead mark goes together with its folder, and a mark without a folder goes too, when it is dead.
                for (const name of await fs.promises.readdir(this.storageDir)) {
                    if (!name.startsWith(BUILDING_PREFIX)) { continue; }
                    const folder = name.slice(BUILDING_PREFIX.length);
                    if (fs.existsSync(path.join(this.storageDir, folder))) { continue; }
                    if (await this.markCounts(path.join(this.storageDir, name))) { continue; }
                    await fs.promises.rm(path.join(this.storageDir, name), { force: true }).catch(() => undefined);
                }
            }, false);
            for (const venv of doomed) { await this.discard(venv); }
        } catch (error) {
            if (!(error instanceof LockHeldError)) { this.log(`Could not remove unused environments: ${error}`); }
        }
    }

    private async discard(venv: string): Promise<void> {
        await fs.promises.rm(venv, { recursive: true, force: true, maxRetries: 3 })
            .catch(error => this.log(`Could not remove ${venv}: ${error}`));
    }

    // ---------------------------------------------------------------- build

    /**
     * Build a new environment beside the active one and switch when it passes
     * `check`. Never an update in place: pip and uv replace packages one by
     * one, so an update that is cut off leaves an environment that is neither
     * the old nor the new one, and offline nothing can repair it.
     */
    private async buildEnvironment(progress?: Progress, token?: vscode.CancellationToken, rebuild = false): Promise<void> {
        const abort = toAbortSignal(token);
        try {
            const venv = await this.buildNew(progress, abort.signal);
            this.keepOld = false;
            this.log(`Environment in use: ${venv}`);
        } catch (error) {
            if (error instanceof ProcessCancelledError) {
                // The next conversion takes the old environment, if it works, instead of asking for the update again.
                this.keepOld = true;
                throw error;
            }
            const old = await this.activeVenv();
            if (!fs.existsSync(this.venvPython(old)) || (await this.check(old)) === 'broken') { throw error; }
            this.keepOld = true;
            const message = error instanceof Error ? error.message : String(error);
            this.log(`Keeping the environment as it is: ${message}`);
            if (rebuild) {
                const suggestion = error instanceof EnvironmentError && error.suggestion ? `${error.suggestion} ` : '';
                throw new EnvironmentError(message, `${suggestion}The environment from before still works and stays in use.`);
            }
            void vscode.window.showWarningMessage(
                'MarkItDown could not update its Python packages. It goes on with the installed ones and tries again when you next open VS Code. Details are in the MarkItDown output channel.');
        } finally {
            abort.dispose();
        }
    }

    /** Returns the new environment, already in use. */
    private async buildNew(progress: Progress | undefined, signal: AbortSignal | undefined): Promise<string> {
        const uv = this.setting<boolean>('useUv', true) ? await this.findUv(signal) : null;

        progress?.report({ message: 'Locating Python…' });
        const probes = await this.probePythons(signal);
        const ranked = rankByWheels(probes, p => p.version, p => p.system);
        const configured = this.setting<string>('pythonPath', '').trim();
        if (configured && ranked.length === 0) {
            // Never swap a configured interpreter for another one silently.
            throw this.noPythonError(probes);
        }

        if (uv) {
            try {
                return await this.buildIn(venv => this.buildWithUv(uv, venv, ranked, progress, signal), signal);
            } catch (error) {
                if (error instanceof ProcessCancelledError || ranked.length === 0) { throw error; }
                this.log(`uv build failed (${error instanceof Error ? error.message : error}); falling back to pip`);
            }
        }
        if (ranked.length === 0) {
            throw this.noPythonError(probes);
        }
        return this.buildWithPip(ranked, progress, signal);
    }

    /** Fill a new folder, check it, switch to it. On any failure the folder goes. */
    private async buildIn(fill: (venv: string) => Promise<void>, signal: AbortSignal | undefined): Promise<string> {
        const venv = await this.newVenv();
        try {
            await fill(venv);
            await this.finish(venv, signal);
            await this.activate(venv);
            await this.dropMark(venv);
            return venv;
        } catch (error) {
            await this.discard(venv);
            await this.dropMark(venv);
            throw error;
        }
    }

    /** uv creates the venv (fetching a managed Python if none is installed) and installs fast. */
    private async buildWithUv(uv: string, venv: string, ranked: Probe[], progress: Progress | undefined, signal: AbortSignal | undefined): Promise<void> {
        progress?.report({ message: 'Creating environment with uv…' });
        // A configured pythonPath is used as given; otherwise the pinned version.
        const configured = this.setting<string>('pythonPath', '').trim();
        const request = configured && ranked.length > 0 ? this.uvPythonRequest(ranked[0].candidate) : UV_PYTHON;
        this.log(`Creating venv with uv (python ${request})`);
        const created = await this.run(uv, ['venv', '--seed', '--python', request, venv], INSTALL_TIMEOUT_MS, signal);
        if (created.exitCode !== 0) {
            const none = whyNoPackages(thisSystem());
            if (none) { throw new EnvironmentError(none, elsewhere()); }
            throw installFailure(created.stderr) === 'network'
                ? new EnvironmentError('uv could not reach the network to download Python or pip.', NETWORK_HELP)
                : new EnvironmentError(`uv could not create the environment: ${lastLines(created.stderr)}`,
                    `Install Python ${supportedRange()} and try again. Full output is in the MarkItDown output channel.`);
        }
        progress?.report({ message: 'Installing markitdown (usually under a minute with uv)…' });
        const installed = await this.install(venv, uv, signal);
        if (installed.exitCode !== 0) {
            throw this.installError(installed, whyNoPackages(thisSystem()));
        }
    }

    /** Try each supported interpreter in turn until one builds a working venv. */
    private async buildWithPip(ranked: Probe[], progress: Progress | undefined, signal: AbortSignal | undefined): Promise<string> {
        let noVenv: EnvironmentError | undefined;
        let noInstall: Error | undefined;
        for (const { candidate: py, version, system } of ranked) {
            let created = false;
            try {
                return await this.buildIn(async venv => {
                    progress?.report({ message: `Creating environment with ${describe(py)}…` });
                    this.log(`Creating venv with ${describe(py)}`);
                    const result = await this.run(py.cmd, [...py.args, '-m', 'venv', venv], TIMEOUTS.createVenv, signal);
                    const problem = this.venvProblem(result, venv, py);
                    if (problem) { throw problem; }
                    created = true;
                    progress?.report({ message: 'Installing markitdown (may take a few minutes)…' });
                    const installed = await this.install(venv, null, signal);
                    if (installed.exitCode !== 0) {
                        throw this.installError(installed, hasKnownWheels(version, system) ? null : this.noWheels(version!, system));
                    }
                }, signal);
            } catch (error) {
                if (error instanceof ProcessCancelledError) { throw error; }
                this.log(`${describe(py)}: ${error instanceof Error ? error.message : error}`);
                if (error instanceof NetworkError) { throw error; } // the next interpreter needs it too
                if (created) {
                    // The first one is the best one, so its message helps most.
                    noInstall = noInstall ?? (error as Error);
                } else {
                    noVenv = noVenv ?? (error instanceof EnvironmentError ? error
                        : new EnvironmentError(`${describe(py)} could not create an environment: ${error instanceof Error ? error.message : error}`, elsewhere()));
                }
            }
        }
        throw noInstall ?? noVenv;
    }

    private venvProblem(created: ProcessResult, venv: string, py: PythonCommand): EnvironmentError | null {
        const output = created.stderr + created.stdout;
        if (/No module named venv|ensurepip is not available/i.test(output)) {
            return new EnvironmentError('Python is installed without the venv module.',
                'On Debian/Ubuntu run "sudo apt install python3-venv", or install uv (https://docs.astral.sh/uv/).');
        }
        if (created.exitCode !== 0) {
            return new EnvironmentError(`${describe(py)} could not create an environment: ${lastLines(output)}`, elsewhere());
        }
        if (!fs.existsSync(this.venvPython(venv))) {
            // Windows redirects what a Store app writes under AppData to a private folder, and venv still exits 0.
            return new EnvironmentError(
                process.platform === 'win32' || /may have moved due to redirects/i.test(output)
                    ? `${describe(py)} comes from the Microsoft Store, and Windows keeps the files it makes where MarkItDown can't use them.`
                    : `${describe(py)} created an environment without a Python in it.`,
                elsewhere());
        }
        return null;
    }

    /** Why the packages are missing for this interpreter, one that hasKnownWheels refused. */
    private noWheels(version: [number, number], system: System): string {
        const none = whyNoPackages(system);
        if (none) { return none; }
        const range = supportedRange(system);
        return `Python ${version.join('.')} does not work here: on this system markitdown's packages exist for Python ${range}.`;
    }

    private async install(venv: string, uv: string | null, signal?: AbortSignal): Promise<ProcessResult> {
        const markitdown = await this.installPackage(this.venvPython(venv), uv, [MARKITDOWN_SPEC], signal);
        if (markitdown.exitCode !== 0) { return markitdown; }
        // Without --only-binary pip would try to compile it.
        const liteparse = await this.installPackage(this.venvPython(venv), uv, ['--only-binary', 'liteparse', LITEPARSE_SPEC], signal);
        if (liteparse.exitCode !== 0) {
            // Trying again helps against a lost connection or a full disk, not against a missing package.
            if (['network', 'disk'].includes(installFailure(liteparse.stderr + liteparse.stdout))) { return liteparse; }
            this.log('LiteParse could not be installed here, so markitdown reads PDFs.');
            await fs.promises.writeFile(path.join(venv, NO_LITEPARSE_FILE), '', 'utf-8');
        }
        return markitdown;
    }

    private installPackage(venvPython: string, uv: string | null, what: string[], signal?: AbortSignal): Promise<ProcessResult> {
        this.log(`Installing ${what[what.length - 1]}${uv ? ' with uv' : ''}`);
        if (uv) {
            return this.run(uv, ['pip', 'install', '--upgrade', '--python', venvPython, ...what],
                INSTALL_TIMEOUT_MS, signal);
        }
        const args = ['-m', 'pip', 'install', '--upgrade', ...what];
        const proxy = this.proxy();
        if (proxy) { args.push('--proxy', proxy); }
        return this.run(venvPython, args, INSTALL_TIMEOUT_MS, signal);
    }

    private async finish(venv: string, signal: AbortSignal | undefined): Promise<void> {
        const check = await this.runPython(this.venvPython(venv), [this.runnerPath, 'check'], TIMEOUTS.firstCheck, signal)
            .catch(error => {
                if (!(error instanceof ProcessTimeoutError)) { throw error; }
                throw new EnvironmentError('markitdown was installed, but its first start took too long.',
                    'Try again. A virus scanner that looks at every new file can cause this.');
            });
        if (check.exitCode !== 0) {
            throw new EnvironmentError(`markitdown was installed but does not work: ${lastLines(check.stderr)}`,
                'Details are in the MarkItDown output channel.');
        }
        await fs.promises.writeFile(path.join(venv, STAMP_FILE), ENV_STAMP, 'utf-8');
        this.log(`Environment ready: markitdown ${check.stdout.trim()}`);
    }

    /** noPackages: known reason why this Python or system cannot have the packages. */
    private installError(result: ProcessResult, noPackages: string | null): EnvironmentError {
        const see = 'The full install output is in the MarkItDown output channel.';
        if (noPackages) {
            return new EnvironmentError(noPackages, elsewhere());
        }
        switch (installFailure(result.stderr + result.stdout)) {
            case 'network':
                return new NetworkError('Failed to install markitdown: the package index (pypi.org, unless you set another one) could not be reached.', NETWORK_HELP);
            case 'no-markitdown':
                return new EnvironmentError('Failed to install markitdown: the package index has no release of it for this Python.',
                    `Check "markitdown.pipIndexUrl" if you set it. ${see}`);
            case 'disk':
                return new EnvironmentError('Failed to install markitdown: the disk is full.', 'It needs about 400 MB. Free some space and try again.');
            default:
                return new EnvironmentError(`Failed to install markitdown: ${lastLines(result.stderr, 1)}`, see);
        }
    }

    private noPythonError(probes: Probe[]): EnvironmentError {
        const none = whyNoPackages(thisSystem());
        if (none) { return new EnvironmentError(none, elsewhere()); }
        const configured = this.setting<string>('pythonPath', '').trim();
        if (configured) {
            const version = probes[0]?.version;
            return new EnvironmentError(version
                ? `The configured markitdown.pythonPath (${configured}) is Python ${version.join('.')}, and markitdown needs ${supportedRange()}.`
                : `The configured markitdown.pythonPath (${configured}) did not run.`,
                'Fix or clear the "markitdown.pythonPath" setting.');
        }
        const rejected = probes
            .filter(p => p.version && !isSupportedPython(p.version))
            .map(p => `${describe(p.candidate)} (${p.version!.join('.')})`);
        return new EnvironmentError(
            rejected.length > 0
                ? `Found Python, but markitdown needs ${supportedRange()}: ${rejected.join(', ')}.`
                : 'Python was not found on PATH.',
            `${elsewhere()} You can also set "markitdown.pythonPath".`);
    }

    // ------------------------------------------------------------ discovery

    private pythonCandidates(): PythonCommand[] {
        const configured = this.setting<string>('pythonPath', '').trim();
        if (configured) {
            return [{ cmd: configured, args: [] }];
        }
        // VS Code can see a different PATH than your terminal (a Dock launch
        // on macOS, for example), so also try the versioned names installers add.
        const minors: number[] = [];
        for (let m = 16; m >= 10; m--) { minors.push(m); }
        if (process.platform === 'win32') {
            return [
                { cmd: 'python', args: [] },
                { cmd: 'python3', args: [] },
                { cmd: 'py', args: ['-3'] },
                ...minors.map(m => ({ cmd: 'py', args: [`-3.${m}`] })),
            ];
        }
        return [
            { cmd: 'python3', args: [] },
            { cmd: 'python', args: [] },
            ...minors.map(m => ({ cmd: `python3.${m}`, args: [] })),
        ];
    }

    /**
     * The Python an environment was made from. Python 3.10 links a new
     * environment to the one that made it, and that one is deleted later. Only
     * the links inside our folder are followed: the next one can be Homebrew's
     * lasting name for a folder that its updates replace. Windows has no links here.
     */
    private async pythonBehind(python: string): Promise<string> {
        let file = python;
        for (let i = 0; i < 10 && file.startsWith(this.storageDir + path.sep); i++) {
            const link = await fs.promises.readlink(file).catch(() => null);
            if (!link) { return python; }
            file = path.resolve(path.dirname(file), link);
        }
        return file;
    }

    /** Ask every candidate for its version, in parallel. Order follows pythonCandidates(). */
    private async probePythons(signal?: AbortSignal): Promise<Probe[]> {
        const candidates = this.pythonCandidates();
        if (!this.setting<string>('pythonPath', '').trim()) {
            // The Python of the present environment may no longer be on PATH.
            candidates.push({ cmd: await this.pythonBehind(this.venvPython(await this.activeVenv())), args: [] });
        }
        return Promise.all(candidates.map(async candidate => {
            const version = await this.queryVersion(candidate, signal).catch(error => {
                if (error instanceof ProcessCancelledError) { throw error; } // Cancel is not "no version"
                return null;
            });
            const system = isSupportedPython(version)
                ? await this.run(candidate.cmd, [...candidate.args, '-c', SYSTEM_QUERY], VERSION_TIMEOUT_MS, signal, false)
                    .then(r => parseSystem(r.stdout), error => {
                        if (error instanceof ProcessCancelledError) { throw error; }
                        return thisSystem();
                    })
                : thisSystem();
            return { candidate, version, system };
        }));
    }

    /** uv's --python request for an interpreter we found. */
    private uvPythonRequest(py: PythonCommand): string {
        if (py.cmd === 'py') {
            return py.args[0]?.replace(/^-/, '') || '3';
        }
        return py.cmd;
    }

    private async findUv(signal?: AbortSignal): Promise<string | null> {
        const home = process.env.HOME || process.env.USERPROFILE || '';
        const exe = process.platform === 'win32' ? 'uv.exe' : 'uv';
        const candidates = ['uv', path.join(home, '.local', 'bin', exe), path.join(home, '.cargo', 'bin', exe)];
        for (const candidate of candidates) {
            try {
                const r = await this.run(candidate, ['--version'], VERSION_TIMEOUT_MS, signal, false);
                if (r.exitCode === 0) { return candidate; }
            } catch (error) {
                if (error instanceof ProcessCancelledError) { throw error; } // Cancel is not "not there"
                /* not there */
            }
        }
        return null;
    }

    /** Version of an interpreter, or null if it ran but printed none. Throws if it cannot run. */
    private async queryVersion(c: PythonCommand, signal?: AbortSignal): Promise<[number, number] | null> {
        const result = await this.run(c.cmd, [...c.args, '--version'], VERSION_TIMEOUT_MS, signal, false);
        if (result.exitCode !== 0) { return null; }
        return parsePythonVersion(result.stdout + ' ' + result.stderr);
    }

    // ---------------------------------------------------------------- lock

    /**
     * Every VS Code window shares one venv in global storage. The lock is a
     * directory (mkdir is atomic) holding the owner's pid, a random id and
     * the host name, so a crashed window's lock can be detected and cleared,
     * and a window removes or renews the lock only while its own id is in it.
     */
    private async withLock<T>(progress: Progress | undefined, token: vscode.CancellationToken | undefined, fn: () => Promise<T>, wait = true): Promise<T> {
        const lockId = randomUUID();
        const ownerFile = path.join(this.lockPath, 'owner.json');
        const ownerNow = () => JSON.stringify({ pid: process.pid, host: os.hostname(), id: lockId, time: Date.now() });
        const started = Date.now();
        let announced = false;
        /**
         * An old lock time seen while it was held: the computer may have
         * slept. It is stale only when the time stands still for
         * TIMEOUTS.lockWatch while this window watches it.
         */
        let watch: { time: number; since: number } | undefined;
        for (;;) {
            try {
                await fs.promises.mkdir(this.lockPath);
                try {
                    await fs.promises.writeFile(ownerFile, ownerNow());
                } catch (error: any) {
                    // ENOENT: a window with an older version took the lock in between: try again.
                    if (error?.code !== 'ENOENT') { throw error; }
                    continue;
                }
                break;
            } catch (error: any) {
                if (error?.code !== 'EEXIST') { throw error; }
                if (token?.isCancellationRequested) { throw new ProcessCancelledError(); }
                const look = await this.lockIsStale();
                if (look.state === 'gone') {
                    watch = undefined;
                    // On Windows a folder that is being deleted is still there
                    // for mkdir: look at Cancel and wait a moment before the next try.
                    await sleep(50);
                    continue;
                }
                if (look.state === 'stale') {
                    watch = undefined;
                    this.log('Clearing a stale environment lock');
                    if (await this.clearStaleLock(look.owner)) { continue; }
                }
                // The clean-up never waits for a lock, and never watches one.
                if (!wait) { throw new LockHeldError(); }
                if (look.state === 'held') {
                    if (look.watch) {
                        if (watch && watch.time === look.watch.time) {
                            if (Date.now() - watch.since >= TIMEOUTS.lockWatch) {
                                this.log('Clearing an environment lock whose time stands still');
                                if (await this.clearStaleLock(look.watch)) { continue; }
                            }
                        } else {
                            watch = { time: look.watch.time, since: Date.now() };
                        }
                    } else {
                        watch = undefined;
                    }
                }
                if (token?.isCancellationRequested) {
                    throw new ProcessCancelledError();
                }
                if (Date.now() - started > LOCK_WAIT_MS) {
                    throw new EnvironmentError('Timed out waiting for another VS Code window to finish setting up MarkItDown.',
                        'Close other VS Code windows and try again.');
                }
                if (!announced) {
                    progress?.report({ message: 'Waiting for another VS Code window to finish setup…' });
                    announced = true;
                }
                await sleep(1000);
            }
        }
        let renewal: Promise<void> = Promise.resolve();
        const heartbeat = setInterval(() => {
            // Renew the time only while the id in the lock is this window's own.
            renewal = fs.promises.readFile(ownerFile, 'utf-8').then(raw => {
                const held = JSON.parse(raw) as LockOwner;
                if (held?.id === lockId) { return fs.promises.writeFile(ownerFile, ownerNow()); }
            }, () => undefined).catch(() => undefined);
        }, LOCK_HEARTBEAT_MS);
        try {
            return await fn();
        } finally {
            clearInterval(heartbeat);
            await renewal; // or the lock is read half-written, or written again after it was given back
            await this.releaseLock(lockId);
        }
    }

    /** Give the lock back, but only while the id in it is this window's own. */
    private async releaseLock(lockId: string): Promise<void> {
        try {
            const raw = await fs.promises.readFile(path.join(this.lockPath, 'owner.json'), 'utf-8');
            const held = JSON.parse(raw) as LockOwner;
            if (held?.id !== lockId) { return; } // another window holds it now: leave it be
            await fs.promises.rm(this.lockPath, { recursive: true, force: true });
        } catch {
            // Gone already, or not ours to judge.
        }
    }

    /**
     * What the lock says at the moment of the look: given back ('gone'),
     * stale with the owner that was judged, or held by another window.
     */
    private async lockIsStale(): Promise<LockLook> {
        let owner: LockOwner | null = null;
        // A file without an id or a host is read too: 0.5.1 in another window writes it so.
        const raw = await fs.promises.readFile(path.join(this.lockPath, 'owner.json'), 'utf-8').catch(() => null);
        if (raw) { try { owner = JSON.parse(raw) as LockOwner; } catch { owner = null; } }
        if (owner) {
            // The process number says something only on the same host.
            if ((owner.host ?? os.hostname()) === os.hostname() && !isAlive(owner.pid)) { return { state: 'stale', owner }; }
            // An old time may only mean the computer slept: it is stale when
            // it stands still for TIMEOUTS.lockWatch, which the caller watches.
            return Date.now() - owner.time > LOCK_STALE_MS ? { state: 'held', watch: owner } : { state: 'held', watch: null };
        }
        // Lock dir without an owner file: the owner died between mkdir and write,
        // or is writing right now. Treat it as stale only after a grace period.
        // A file that is there but can't be read is being renewed: its own time counts, not the folder's.
        const file = raw === null ? null : await fs.promises.stat(path.join(this.lockPath, 'owner.json')).catch(() => null);
        const stat = file ?? await fs.promises.stat(this.lockPath).catch(() => null);
        if (!stat) { return { state: 'gone' }; } // the folder is gone: the lock was given back
        return Date.now() - stat.mtimeMs > 30000 ? { state: 'stale', owner: null } : { state: 'held', watch: null };
    }

    /**
     * Clear a lock judged stale: it is renamed to a name of its own first,
     * then its owner.json is compared with the one that was judged. Is it
     * another one, a window was faster and has taken the lock: it is renamed
     * back. When that fails, because a third window holds the place by now,
     * the one moved aside is removed. Apart from that only the judged one is
     * removed. False when it can't be moved now: Windows refuses that while
     * another window reads the file in it, so the caller waits and looks again.
     */
    private async clearStaleLock(judged: LockOwner | null): Promise<boolean> {
        const aside = path.join(this.storageDir, `markitdown-lock-${randomUUID()}`);
        try {
            await fs.promises.rename(this.lockPath, aside);
        } catch (error: any) {
            return error?.code === 'ENOENT'; // given back in the moment: nothing to clear
        }
        let moved: LockOwner | null = null;
        const raw = await fs.promises.readFile(path.join(aside, 'owner.json'), 'utf-8').catch(() => null);
        if (raw) { try { moved = JSON.parse(raw) as LockOwner; } catch { moved = null; } }
        if (sameOwner(moved, judged)) {
            await fs.promises.rm(aside, { recursive: true, force: true }).catch(() => undefined);
            return true;
        }
        // Another window was faster and holds the lock: give the place back.
        try {
            await fs.promises.rename(aside, this.lockPath);
        } catch {
            // A third window holds the place by now: remove the one moved aside.
            await fs.promises.rm(aside, { recursive: true, force: true }).catch(() => undefined);
        }
        return true;
    }

    // ------------------------------------------------------------- process

    /** Environment for every child: UTF-8 I/O, no inherited settings that break venvs, proxy and index. */
    private childEnv(): NodeJS.ProcessEnv {
        const env: NodeJS.ProcessEnv = { ...process.env };
        for (const key of ['PYTHONPATH', 'PYTHONHOME', 'PYTHONSTARTUP', 'PIP_USER', 'PIP_REQUIRE_VIRTUALENV', 'VIRTUAL_ENV']) {
            delete env[key];
        }
        env.PYTHONUTF8 = '1';
        env.PYTHONIOENCODING = 'utf-8';
        env.PIP_DISABLE_PIP_VERSION_CHECK = '1';
        // onnxruntime, which markitdown loads, reports to Microsoft unless this is set.
        env.ORT_DISABLE_TELEMETRY = '1';
        const proxy = this.proxy();
        if (proxy) {
            env.HTTPS_PROXY = env.HTTPS_PROXY || proxy;
            env.HTTP_PROXY = env.HTTP_PROXY || proxy;
        }
        const index = this.setting<string>('pipIndexUrl', '').trim();
        if (index) {
            env.PIP_INDEX_URL = index;
            env.UV_INDEX_URL = index;
        }
        return env;
    }

    /** Run a command, optionally streaming its output to the MarkItDown output channel. */
    private run(cmd: string, args: string[], timeoutMs: number, signal?: AbortSignal, stream = true): Promise<ProcessResult> {
        return runProcess(cmd, args, {
            timeoutMs,
            signal,
            env: this.childEnv(),
            // Not the workspace: on Windows a bare `python` is looked up in the cwd first.
            cwd: this.storageDir,
            onOutput: stream ? chunk => this.errorHandler.append(chunk) : undefined,
        });
    }

    /** Run the venv's Python in isolated mode (-I: no user site, no script-dir imports, no PYTHON* env). */
    private async runPython(python: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<ProcessResult> {
        try {
            // -I implies -E, which ignores PYTHONUTF8; -X utf8 sets UTF-8 mode directly.
            return await runProcess(python, ['-I', '-X', 'utf8', ...args], {
                timeoutMs, signal, env: this.childEnv(), cwd: this.storageDir,
            });
        } catch (error) {
            // ENOENT when it was removed, ENOEXEC and others when it was made for another computer.
            if ((error as NodeJS.ErrnoException)?.syscall?.startsWith('spawn')) {
                this.log(`${error}`);
                throw new EnvironmentError('The Python of the MarkItDown environment is missing or cannot start.',
                    'A new environment is built on the next conversion.');
            }
            throw error;
        }
    }

    // ---------------------------------------------------------------- misc

    private venvPython(venv: string): string {
        return process.platform === 'win32'
            ? path.join(venv, 'Scripts', 'python.exe')
            : path.join(venv, 'bin', 'python');
    }

    private async liteparseIsDue(venv: string): Promise<boolean> {
        const failed = await fs.promises.stat(path.join(venv, NO_LITEPARSE_FILE)).catch(() => null);
        return failed !== null && Date.now() - failed.mtimeMs > NO_LITEPARSE_MS;
    }

    private async readStamp(venv: string): Promise<string | null> {
        return fs.promises.readFile(path.join(venv, STAMP_FILE), 'utf-8').then(s => s.trim(), () => null);
    }

    private proxy(): string {
        return vscode.workspace.getConfiguration('http').get<string>('proxy', '').trim();
    }

    private setting<T>(key: string, fallback: T): T {
        return vscode.workspace.getConfiguration('markitdown').get<T>(key, fallback);
    }

    private log(line: string): void {
        this.errorHandler.log(`[${new Date().toISOString()}] ${line}`);
    }
}

function lastLines(text: string, n = 3): string {
    return text.trim().split(/\r?\n/).slice(-n).join(' ');
}

function sameOwner(a: LockOwner | null, b: LockOwner | null): boolean {
    if (!a || !b) { return !a && !b; }
    return a.pid === b.pid && a.time === b.time && (a.id ?? null) === (b.id ?? null) && (a.host ?? '') === (b.host ?? '');
}

function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0); // sends nothing; throws if the process is gone
        return true;
    } catch (error: any) {
        return error?.code !== 'ESRCH';
    }
}
