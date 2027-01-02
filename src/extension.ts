import * as vscode from 'vscode';
import * as path from 'path';
import { ConversionOrchestrator, isSupportedFile, ways } from './conversion/orchestrator';
import { findFiles, LeftOut } from './conversion/findFiles';
import { claimKey } from './conversion/outputPath';
import { BatchResult, listFiles, question, summarize } from './conversion/messages';
import { Converter } from './conversion/way';
import { BuiltIn } from './python/builtIn';
import { PythonEnvironmentManager } from './python/environmentManager';
import { allowChildren, killAllChildren } from './python/process';
import { ConfigurationManager } from './config/configurationManager';
import { ErrorHandler, categorize, ErrorCategory } from './utils/errorHandler';
import { SUPPORTED_EXTENSIONS } from './formats';

let errorHandler: ErrorHandler;
let pythonManager: PythonEnvironmentManager;
let orchestrator: ConversionOrchestrator;
let builtIn: BuiltIn;
let converter: Converter;
let initializePromise: Promise<void> | null = null;

const FOLDER_CONFIRM_THRESHOLD = 25;

/**
 * Set up the Python environment when a file needs one, behind a cancellable progress
 * notification. Later calls reuse the promise. A failure resets it so the
 * next command retries (after the user installs Python, say).
 */
function ensureInitialized(): Promise<void> {
    if (!initializePromise) {
        initializePromise = (async () => {
            try {
                await vscode.window.withProgress(
                    { location: vscode.ProgressLocation.Notification, title: 'MarkItDown', cancellable: true },
                    (progress, token) => pythonManager.initialize(progress, token)
                );
            } catch (error) {
                initializePromise = null;
                throw error;
            }
        })();
    }
    return initializePromise;
}

export function activate(context: vscode.ExtensionContext) {
    // A previous deactivate closed the process module: open it again.
    allowChildren();
    errorHandler = new ErrorHandler();
    pythonManager = new PythonEnvironmentManager(context, errorHandler);
    const configManager = new ConfigurationManager();
    const log = (line: string) => errorHandler.log(`[${new Date().toISOString()}] ${line}`);
    builtIn = new BuiltIn(context.extensionPath, log);
    converter = new Converter({
        python: pythonManager, builtIn, setUp: ensureInitialized, log,
        pythonPath: () => vscode.workspace.getConfiguration('markitdown').get<string>('pythonPath', '').trim(),
    });
    orchestrator = new ConversionOrchestrator(converter, configManager, errorHandler);

    context.subscriptions.push(
        vscode.commands.registerCommand('markitdown.convertFile',
            (uri?: vscode.Uri, selected?: vscode.Uri[]) => report(() => convertCommand(uri, selected), 'Failed to convert')),

        vscode.commands.registerCommand('markitdown.rebuildEnvironment', () => report(async () => {
            initializePromise = null;
            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: 'MarkItDown: rebuilding environment', cancellable: true },
                (progress, token) => pythonManager.rebuild(progress, token)
            );
            converter.forget();
            vscode.window.showInformationMessage('MarkItDown environment rebuilt.');
        }, 'Failed to rebuild the environment')),

        vscode.commands.registerCommand('markitdown.showEnvironmentInfo', () => report(async () => {
            const info = `${await converter.describe(ways(configManager.getConfiguration()))}\n${await pythonManager.describeEnvironment()}`;
            errorHandler.log(`--- Environment info ---\n${info}`);
            errorHandler.outputChannel.show();
        }, 'Failed to read environment info')),

        { dispose: () => errorHandler.dispose() }
    );
}

/** Run a command and report a failure once. */
async function report(fn: () => Promise<void>, context: string): Promise<void> {
    try {
        await fn();
    } catch (error) {
        if (categorize(error).category === ErrorCategory.EnvironmentMissing) {
            initializePromise = null; // re-check the environment on the next command
        }
        errorHandler.handleError(error, context);
    }
}

/**
 * The file in front: the active tab's `uri`, or its `modified` in a comparison.
 * Read the two fields, don't test the class: text, custom and notebook tabs all have them.
 */
function activeTabUri(): vscode.Uri | undefined {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input as
        { uri?: vscode.Uri; modified?: vscode.Uri } | undefined;
    return input?.modified ?? input?.uri;
}

async function convertCommand(uri?: vscode.Uri, selected?: vscode.Uri[]): Promise<void> {
    const front = activeTabUri();
    let targets: vscode.Uri[];
    if (selected && selected.length > 0) {
        targets = selected; // Explorer multi-select passes the full selection second
    } else if (uri) {
        targets = [uri];
    } else if (front?.scheme === 'file' && isSupportedFile(front.fsPath)) {
        targets = [front];
    } else {
        const picked = await vscode.window.showOpenDialog({
            canSelectMany: true,
            openLabel: 'Convert to Markdown',
            filters: { 'Supported Files': [...SUPPORTED_EXTENSIONS] }
        });
        if (!picked || picked.length === 0) { return; }
        targets = picked;
    }

    const found = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Looking for files', cancellable: true },
        (_progress, token) => findFiles(targets.map(t => t.fsPath), () => token.isCancellationRequested)
    );
    if (found.cancelled) { return; } // nothing is converted, and no message comes

    if (found.folder && found.files.length > FOLDER_CONFIRM_THRESHOLD) {
        const choice = await vscode.window.showWarningMessage(
            question(found.files), { modal: true }, 'Convert');
        if (choice !== 'Convert') { return; }
    }

    // A selected file keeps its own uri: one that is not on disk is refused, not read from the disk.
    const given = new Map(targets.map(t => [t.fsPath, t]));
    const files = found.files.map(p => given.get(p) ?? vscode.Uri.file(p));
    if (files.length === 0) {
        if (found.left.length > 0) {
            const text = `MarkItDown: no supported files found, ${found.left.length} left out.`;
            errorHandler.log(`[${new Date().toISOString()}] ${text}\n${listFiles({ converted: [], nothing: [], failed: [], skipped: 0, left: found.left })}`);
            vscode.window.showWarningMessage(text, 'Show Details').then(s => {
                if (s === 'Show Details') { errorHandler.outputChannel.show(); }
            });
        } else {
            vscode.window.showWarningMessage('MarkItDown: no supported files found.');
        }
        return;
    }

    if (files.length === 1) {
        await orchestrator.check(files[0]); // refused before the question and the setup
    }
    if (!await settleEdits(files)) { return; }
    await orchestrator.prepare(files);

    if (files.length === 1 && targets.length === 1 && targets[0].fsPath === files[0].fsPath && found.left.length === 0) {
        await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `Converting ${path.basename(files[0].fsPath)}`, cancellable: true },
            (progress, token) => orchestrator.convertFile(files[0], { token, note: message => progress.report({ message }) })
        );
        return;
    }
    await convertBatch(files, found.left);
}

/** Python reads the disk, so ask what to do with unsaved edits. False when the question was closed. */
async function settleEdits(files: vscode.Uri[]): Promise<boolean> {
    const wanted = new Set(files.map(f => claimKey(f.fsPath)));
    // Only documents on disk: the old side of a comparison and the cells of a notebook have the same path.
    const dirty = [...vscode.workspace.textDocuments, ...vscode.workspace.notebookDocuments]
        .filter(d => d.isDirty && d.uri.scheme === 'file' && wanted.has(claimKey(d.uri.fsPath)));
    if (dirty.length === 0) { return true; }
    const text = dirty.length === 1
        ? `${path.basename(dirty[0].uri.fsPath)} has unsaved changes.`
        : `${dirty.length} files have unsaved changes.`;
    const choice = await vscode.window.showWarningMessage(text,
        { modal: true, detail: 'MarkItDown converts the file on disk.' }, 'Save and Convert', 'Convert Without Saving');
    if (choice === 'Save and Convert') {
        for (const document of dirty) {
            if (!await document.save()) { throw new Error(`${path.basename(document.uri.fsPath)} could not be saved.`); }
        }
    }
    return choice !== undefined;
}

/** One progress bar, one summary, every file with its result in the output channel. */
async function convertBatch(files: vscode.Uri[], left: LeftOut[]): Promise<void> {
    const result: BatchResult = { converted: [], nothing: [], failed: [], skipped: 0, left };
    const claimed = new Set<string>();
    let noSpeech = ''; // why sounds can't be written down here, after the first one

    await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'MarkItDown', cancellable: true },
        async (progress, token) => {
            for (let i = 0; i < files.length; i++) {
                const input = files[i].fsPath;
                if (token.isCancellationRequested) { result.skipped = files.length - i; break; }
                const message = `${i + 1} of ${files.length}: ${path.basename(input)}`;
                progress.report({ message, increment: 100 / files.length });
                if (noSpeech && orchestrator.asksForSpeech(files[i])) {
                    result.failed.push({ input, error: noSpeech });
                    continue;
                }
                const note = (more: string) => progress.report({ message: more ? `${message}. ${more}` : message });
                try {
                    const { outputPath, warnings } = await orchestrator.convertFile(files[i], { token, quiet: true, claimed, note });
                    if (outputPath) {
                        result.converted.push({ input, output: outputPath, warnings });
                    } else {
                        result.nothing.push({ input, warnings });
                    }
                } catch (error) {
                    const info = categorize(error);
                    if (info.category === ErrorCategory.Cancelled) { result.skipped = files.length - i; break; }
                    if (info.category === ErrorCategory.EnvironmentMissing) {
                        initializePromise = null; // rebuild on the next command
                        result.failed.push({ input, error: info.message });
                        if (orchestrator.asksForSpeech(files[i])) { noSpeech = info.message; continue; }
                        result.skipped = files.length - i - 1;
                        result.stopped = info.message;
                        break; // every other file would fail the same way
                    }
                    result.failed.push({ input, error: info.message });
                }
            }
        }
    );

    const { text, warn } = summarize(result);
    errorHandler.log(`[${new Date().toISOString()}] ${text}\n${listFiles(result)}`);
    if (warn) {
        vscode.window.showWarningMessage(text, 'Show Details').then(s => {
            if (s === 'Show Details') { errorHandler.outputChannel.show(); }
        });
    } else if (result.converted.length > 0) {
        vscode.window.showInformationMessage(text, 'Open First').then(s => {
            if (s === 'Open First') { orchestrator.openFile(result.converted[0].output); }
        });
    } else {
        vscode.window.showInformationMessage(text);
    }
}

export function deactivate() {
    // Stop any install or conversion still running (they run in their own
    // process group, so they would otherwise outlive the window).
    killAllChildren();
    builtIn?.dispose();
}
