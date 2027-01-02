import * as vscode from 'vscode';

export interface MarkitdownConfig {
    openFileOnSuccess: boolean;
    overwriteExisting: boolean;
    /** Empty = next to the source file. Absolute, or relative to the file's workspace folder. */
    outputDirectory: string;
    keepDataUris: boolean;
    audioTranscription: boolean;
    /** `markitdown`, or anything else for LiteParse. */
    pdfEngine: string;
    pdfHeaders: boolean;
    conversionTimeoutSeconds: number;
}

const DEFAULTS: MarkitdownConfig = {
    openFileOnSuccess: true,
    overwriteExisting: false,
    outputDirectory: '',
    keepDataUris: false,
    audioTranscription: false,
    pdfEngine: 'liteparse',
    pdfHeaders: true,
    conversionTimeoutSeconds: 600,
};

export class ConfigurationManager {
    private static readonly SECTION = 'markitdown';

    /**
     * The settings that count for `resource`, when it is given: a value somebody
     * has set for the user or the workspace stays, and in a workspace with
     * several folders a value in a folder's own settings counts for that
     * folder's files.
     */
    public getConfiguration(resource?: vscode.Uri): MarkitdownConfig {
        const config = vscode.workspace.getConfiguration(ConfigurationManager.SECTION, resource);
        const pick = <K extends keyof MarkitdownConfig>(key: K): MarkitdownConfig[K] => {
            const value = config.get<MarkitdownConfig[K]>(key, DEFAULTS[key]);
            if (typeof value !== typeof DEFAULTS[key]) {
                console.warn(`[MarkItDown] Invalid value for "${key}", using default ${DEFAULTS[key]}`);
                return DEFAULTS[key];
            }
            return value;
        };
        const timeout = pick('conversionTimeoutSeconds');
        return {
            openFileOnSuccess: pick('openFileOnSuccess'),
            overwriteExisting: pick('overwriteExisting'),
            outputDirectory: pick('outputDirectory').trim(),
            keepDataUris: pick('keepDataUris'),
            audioTranscription: pick('audioTranscription'),
            pdfEngine: pick('pdfEngine'),
            pdfHeaders: pick('pdfHeaders'),
            conversionTimeoutSeconds: timeout > 0 ? timeout : DEFAULTS.conversionTimeoutSeconds,
        };
    }

    public onConfigurationChanged(callback: (config: MarkitdownConfig) => void): vscode.Disposable {
        return vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration(ConfigurationManager.SECTION)) {
                callback(this.getConfiguration());
            }
        });
    }
}
