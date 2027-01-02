import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { ConfigurationManager, MarkitdownConfig } from '../config/configurationManager';
import { ErrorHandler, ConversionError } from '../utils/errorHandler';
import { SUPPORTED_EXTENSIONS } from '../formats';
import { announce, trimOutput } from './messages';
import { Converter } from './way';
import { resolveOutputPath, resolveOutputDir, ownResultPath, claimKey, expandOutputDirectory } from './outputPath';

export interface ConvertOptions {
    token?: vscode.CancellationToken;
    /** Batch mode: no per-file notifications or editor tabs. */
    quiet?: boolean;
    /** Keys (claimKey) of output paths already used in this batch, so two inputs never share one. */
    claimed?: Set<string>;
    /** A word for the notification about what takes time. */
    note?: (message: string) => void;
}

export interface ConvertOutcome {
    /** Null when the file holds no text: nothing was written, and the warnings say why. */
    outputPath: string | null;
    warnings: string[];
}

const SUPPORTED = new Set(SUPPORTED_EXTENSIONS.map(e => `.${e}`));

export function isSupportedFile(filePath: string): boolean {
    return SUPPORTED.has(path.extname(filePath).toLowerCase());
}

/** The settings that decide whether a file needs an installed Python. */
export function ways(config: MarkitdownConfig): { transcribeAudio: boolean; pdfWithMarkitdown: boolean } {
    return { transcribeAudio: config.audioTranscription, pdfWithMarkitdown: config.pdfEngine === 'markitdown' };
}

export class ConversionOrchestrator {
    constructor(
        private readonly converter: Pick<Converter, 'convertFile'> & Partial<Pick<Converter, 'prepare' | 'asksForSpeech'>>,
        private readonly configManager: ConfigurationManager,
        private readonly errorHandler: ErrorHandler
    ) {}

    /**
     * Refuse a file that cannot be converted: another scheme, another type, or
     * not readable. Called before the setup starts, and by `convertFile` itself.
     */
    public async check(uri: vscode.Uri): Promise<void> {
        if (uri.scheme !== 'file') {
            throw new Error(`MarkItDown can only convert files on disk (this one is on "${uri.scheme}").`);
        }
        const inputPath = uri.fsPath;
        const fileExtension = path.extname(inputPath).toLowerCase();
        if (!SUPPORTED.has(fileExtension)) {
            throw new Error(`Unsupported file format: ${fileExtension || '(no extension)'}`);
        }
        try {
            await fs.promises.access(inputPath, fs.constants.R_OK);
        } catch {
            throw new Error(`File not found or not readable: ${inputPath}`);
        }
    }

    /** The setup of Python before the first file, when a setting or this VS Code needs it. In a folder a sound waits for its turn. */
    public async prepare(files: vscode.Uri[]): Promise<void> {
        for (const uri of files) {
            if (files.length > 1 && this.asksForSpeech(uri)) { continue; }
            await this.converter.prepare?.(uri.fsPath, ways(this.configManager.getConfiguration(uri)));
        }
    }

    /** This sound needs Python, and the other files don't. */
    public asksForSpeech(uri: vscode.Uri): boolean {
        return this.converter.asksForSpeech?.(uri.fsPath, ways(this.configManager.getConfiguration(uri))) ?? false;
    }

    /** Convert one file. Throws on failure; the caller reports it. */
    public async convertFile(uri: vscode.Uri, opts: ConvertOptions = {}): Promise<ConvertOutcome> {
        await this.check(uri);
        const config = this.configManager.getConfiguration(uri);
        const inputPath = uri.fsPath;

        const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
        const home = os.homedir();
        // Throws before any folder is made when the setting cannot be filled in.
        const outputDirectory = expandOutputDirectory(config.outputDirectory, home, workspaceRoot !== undefined);
        const claimed = opts.claimed ?? new Set<string>();
        const exists = async (p: string) =>
            claimed.has(claimKey(p)) || fs.promises.access(p).then(() => true, () => false);

        // With overwrite on, only a path that no other source can have is replaced. Every other
        // path is checked on disk, and gets a number when it is taken.
        let wanted = inputPath;
        let dir = resolveOutputDir(outputDirectory, inputPath, workspaceRoot);
        let replace = false;
        if (config.overwriteExisting) {
            const listed = await fs.promises.readdir(path.dirname(inputPath)).catch(() => undefined);
            // Every open folder counts with its OWN setting; one that cannot be filled in
            // writes nowhere and never stops this file.
            const folders = (vscode.workspace.workspaceFolders ?? []).map(f => {
                let setting: string | undefined;
                try {
                    setting = expandOutputDirectory(this.configManager.getConfiguration(f.uri).outputDirectory, home, true);
                } catch {
                    setting = undefined;
                }
                return { root: f.uri.fsPath, setting };
            });
            const rule = ownResultPath({
                inputPath, setting: outputDirectory, workspaceRoot, folders,
                names: (listed ?? []).filter(isSupportedFile),
                folderListed: listed !== undefined, claimed,
            });
            wanted = rule.path;
            dir = path.dirname(rule.path);
            replace = rule.own;
        }
        if (dir) {
            await fs.promises.mkdir(dir, { recursive: true });
        }
        const pick = () => resolveOutputPath(wanted, { overwriteExisting: false, outputDir: dir }, exists);

        let outputPath = replace ? wanted : await pick();
        claimed.add(claimKey(outputPath));

        const convert = () => this.converter.convertFile(inputPath, outputPath, {
            keepDataUris: config.keepDataUris,
            ...ways(config),
            pdfHeaders: config.pdfHeaders,
            noClobber: !replace,
            timeoutMs: config.conversionTimeoutSeconds * 1000,
            token: opts.token,
            note: opts.note,
        });

        let result;
        try {
            result = await convert();
        } catch (error) {
            // Another process created the file between our check and the write: pick again once.
            if (error instanceof ConversionError && error.errorType === 'exists') {
                outputPath = await pick();
                claimed.add(claimKey(outputPath));
                result = await convert();
            } else {
                throw error;
            }
        }

        const written = result.chars > 0 ? outputPath : null;
        if (!written) { claimed.delete(claimKey(outputPath)); }
        const stderr = trimOutput(result.stderr);
        if (stderr) {
            this.errorHandler.log(`[${new Date().toISOString()}] Messages while converting ${inputPath}:\n${stderr}`);
        }
        if (!opts.quiet) {
            await this.announce(inputPath, written, result.warnings, config.openFileOnSuccess);
        }
        return { outputPath: written, warnings: result.warnings };
    }

    private async announce(inputPath: string, outputPath: string | null, warnings: string[], openOnSuccess: boolean): Promise<void> {
        this.errorHandler.log([`[${new Date().toISOString()}] ${inputPath} -> ${outputPath ?? 'nothing to convert'}`, ...warnings.map(w => `    ${w}`)].join('\n'));
        if (outputPath && openOnSuccess) {
            await this.openFile(outputPath);
        }
        const { text, warn, details } = announce(path.basename(inputPath), outputPath && path.basename(outputPath), warnings);
        const buttons = [...(outputPath ? ['Open File'] : []), ...(details ? ['Show Details'] : [])];
        const show = warn ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
        show(text, ...buttons).then(selection => {
            if (selection === 'Open File' && outputPath) { this.openFile(outputPath); }
            if (selection === 'Show Details') { this.errorHandler.outputChannel.show(); }
        });
    }

    public async openFile(filePath: string): Promise<void> {
        try {
            const document = await vscode.workspace.openTextDocument(filePath);
            await vscode.window.showTextDocument(document);
        } catch (error) {
            this.errorHandler.handleError(error, 'Failed to open converted file');
        }
    }
}
