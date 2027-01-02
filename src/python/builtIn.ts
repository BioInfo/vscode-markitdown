// Converts with the Python we bring along (engine/main.mjs). No vscode import, so plain-Node tests reach it.
import * as os from 'os';
import * as path from 'path';
import { ConversionError } from '../utils/errorCategory';
import { OwnProcess } from './ownProcess';
import { ProcessTimeoutError } from './process';
import { ConversionOptions, ConversionResult, convertArgs, howItEnded, readLine, resultLine, stoppedAfter, toAbortSignal, withoutResult } from './runner';

const GB = 1024 ** 3;
const IDLE_MS = 5 * 60 * 1000;

/** The runner's words for a sound that was not written down, and ours for the one case where its advice is wrong: the setting is on. */
const SPEECH_OFF = /Speech is written down only when the setting "markitdown\.audioTranscription" is on\. It sends the sound to Google\./g;
const SPEECH_IN_ZIP = 'Speech in a ZIP file is written down only with Python. Run "MarkItDown: Rebuild Environment".';

export class BuiltIn {
    private readonly process: OwnProcess;

    constructor(extensionPath: string, private readonly log: (line: string) => void) {
        this.process = new OwnProcess({
            entry: path.join(extensionPath, 'engine', 'main.mjs'),
            // WebAssembly holds 4 GB at most.
            env: { MARKITDOWN_MEMORY: String(Math.min(4 * GB, Math.floor(os.totalmem() * 0.75))) },
            idleMs: IDLE_MS,
            restartAboveBytes: GB,
        });
    }

    public async convertFile(inputPath: string, outputPath: string, opts: ConversionOptions): Promise<ConversionResult> {
        const args = convertArgs(inputPath, outputPath, { ...opts, transcribeAudio: false, pdfWithMarkitdown: false });
        const abort = toAbortSignal(opts.token);
        try {
            if (!this.process.isUp) { opts.note?.('Starting, this takes a few seconds the first time.'); }
            const result = await this.process.run(args, { timeoutMs: opts.timeoutMs, signal: abort.signal, onSent: () => opts.note?.('') });
            const line = resultLine(result);
            if (!line) {
                this.log(`Converter produced no result (${howItEnded(result)}). stderr:\n${result.stderr}`);
                throw withoutResult(result);
            }
            const answer = readLine(line, result.stderr);
            return opts.transcribeAudio
                ? { ...answer, warnings: answer.warnings.map(w => w.replace(SPEECH_OFF, SPEECH_IN_ZIP)) } : answer;
        } catch (error) {
            if (error instanceof ProcessTimeoutError) { throw stoppedAfter(opts.timeoutMs); }
            if (error instanceof ConversionError && error.errorType === 'memory' && /\.xlsx?$/i.test(inputPath)) {
                throw new ConversionError('This workbook is too large to convert here. Split it, or run "MarkItDown: Rebuild Environment" ' +
                    'to convert it with Python, which can use more memory.', 'memory');
            }
            throw error;
        } finally {
            abort.dispose();
        }
    }

    public dispose(): void { this.process.dispose(); }
}
