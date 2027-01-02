// Which files an installed Python converts, and which the one we bring along. No vscode import, so plain-Node tests reach it.
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { StartError } from '../python/ownProcess';
import { ConversionOptions, ConversionResult } from '../python/runner';
import { EnvironmentError } from '../utils/errorCategory';

const SOUNDS = new Set(['.mp3', '.wav', '.m4a', '.mp4']);
/** VS Code 1.82 has Node 18, which the built-in way needs. */
const FIRST_NODE = 18;

interface Side {
    convertFile(inputPath: string, outputPath: string, opts: ConversionOptions): Promise<ConversionResult>;
}

export interface Ways {
    python: Side & {
        /** Looks at the disk only: an environment of this version is there. */
        hasEnvironment(): Promise<boolean>;
        /** Starts its Python: it works, or is too slow to say. */
        works(): Promise<boolean>;
    };
    builtIn: Side;
    /** Builds the environment when it has to, and says so to the person. */
    setUp: () => Promise<void>;
    pythonPath: () => string;
    log: (line: string) => void;
    /** The major version of Node that VS Code runs on. */
    node?: number;
}

type Asked = Pick<ConversionOptions, 'pdfWithMarkitdown' | 'transcribeAudio'>;

export class Converter {
    /** One look at the environment for a window. */
    private working?: Promise<boolean>;
    private builtInFailed = false;
    private readonly node: number;

    constructor(private readonly ways: Ways) {
        this.node = ways.node ?? Number(process.versions.node.split('.')[0]);
    }

    /** Why this file needs an installed Python, in a sentence for the person; '' when no setting asks for it. */
    public asksForPython(inputPath: string, opts: Asked): string {
        if (this.ways.pythonPath()) {
            return '"markitdown.pythonPath" is set, so MarkItDown uses that Python. Without this setting, it converts files without one.';
        }
        if (opts.pdfWithMarkitdown) {
            return '"markitdown.pdfEngine" is set to markitdown, which needs Python. Without this setting, MarkItDown converts PDFs without it.';
        }
        if (this.asksForSpeech(inputPath, opts)) {
            return '"markitdown.audioTranscription" is on, which needs Python. All other files convert without it.';
        }
        return '';
    }

    /** Only this sound needs Python, not the other files beside it. */
    public asksForSpeech(inputPath: string, opts: Asked): boolean {
        return opts.transcribeAudio && !opts.pdfWithMarkitdown && !this.ways.pythonPath()
            && SOUNDS.has(path.extname(inputPath).toLowerCase());
    }

    /** The setup, before the first file, when it is certain that this file needs it. */
    public async prepare(inputPath: string, opts: Asked): Promise<void> {
        const asked = this.asksForPython(inputPath, opts);
        if (asked || !this.canBuiltIn()) { await this.setUp(asked); }
    }

    public async convertFile(inputPath: string, outputPath: string, opts: ConversionOptions): Promise<ConversionResult> {
        const part = `.markitdown-${randomBytes(6).toString('hex')}.tmp`;
        try {
            return await this.convert(inputPath, outputPath, { ...opts, part });
        } catch (error) {
            // A runner that was killed can't remove it itself.
            await fs.promises.unlink(path.join(path.dirname(outputPath), part)).catch(() => undefined);
            throw error;
        }
    }

    /** Which way files go now, and why, for "Show Environment Info". */
    public async describe(opts: Asked): Promise<string> {
        const asked = this.asksForPython('', opts);
        if (asked) { return `Converts with: Python. ${asked}`; }
        if (await this.hasPython()) { return 'Converts with: Python, in the environment below.'; }
        return this.canBuiltIn() ? 'Converts with: what MarkItDown brings along. No Python is needed.'
            : 'Converts with: Python. What MarkItDown brings along does not run in this VS Code.';
    }

    /** The environment was built or removed: look again. */
    public forget(): void { this.working = undefined; }

    private canBuiltIn(): boolean { return this.node >= FIRST_NODE && !this.builtInFailed; }

    private async convert(inputPath: string, outputPath: string, opts: ConversionOptions): Promise<ConversionResult> {
        const { python, builtIn, log } = this.ways;
        const asked = this.asksForPython(inputPath, opts);
        if (!asked && await this.hasPython()) {
            try {
                return await python.convertFile(inputPath, outputPath, opts);
            } catch (error) {
                // Only an environment that no longer works: any other answer about the file stands.
                if (!(error instanceof EnvironmentError) || !this.canBuiltIn()) { throw error; }
                this.working = Promise.resolve(false);
                log(`The Python environment no longer works (${error.message}) MarkItDown converts without it.`);
            }
        }
        if (!asked && this.canBuiltIn()) {
            try {
                return await builtIn.convertFile(inputPath, outputPath, opts);
            } catch (error) {
                if (!(error instanceof StartError)) { throw error; }
                this.builtInFailed = true;
                log(`What MarkItDown brings along does not start here, so it uses Python: ${error.message}`);
            }
        }
        await this.setUp(asked);
        return python.convertFile(inputPath, outputPath, opts);
    }

    private async hasPython(): Promise<boolean> {
        if (!this.working) {
            const look = (async () => await this.ways.python.hasEnvironment() && await this.ways.python.works())();
            this.working = look;
            look.catch(() => { if (this.working === look) { this.working = undefined; } });
        }
        return this.working;
    }

    private async setUp(asked: string): Promise<void> {
        try {
            await this.ways.setUp();
        } catch (error) {
            if (asked && error instanceof EnvironmentError) { throw new EnvironmentError(`${asked} ${error.message}`, error.suggestion); }
            throw error;
        }
    }
}
