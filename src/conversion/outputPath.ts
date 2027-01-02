import * as path from 'path';

const MAX_ATTEMPTS = 100;

export interface OutputPathOptions {
    overwriteExisting: boolean;
    /** Directory for the .md file; defaults to the input file's directory. */
    outputDir?: string;
}

/**
 * Pick the .md path for an input file. With overwrite off, never returns a
 * path that `exists` reports as taken: it tries name-1.md .. name-100.md and
 * then throws. `exists` is injected so this is testable without a filesystem,
 * and so a batch can mark paths it already claimed.
 */
export async function resolveOutputPath(
    inputPath: string,
    opts: OutputPathOptions,
    exists: (p: string) => Promise<boolean>
): Promise<string> {
    const dir = opts.outputDir || path.dirname(inputPath);
    const baseName = path.basename(inputPath, path.extname(inputPath));
    const outputPath = path.join(dir, `${baseName}.md`);

    if (opts.overwriteExisting || !(await exists(outputPath))) {
        return outputPath;
    }
    for (let counter = 1; counter <= MAX_ATTEMPTS; counter++) {
        const candidate = path.join(dir, `${baseName}-${counter}.md`);
        if (!(await exists(candidate))) {
            return candidate;
        }
    }
    throw new Error(
        `Could not find a free filename after ${MAX_ATTEMPTS} attempts. ` +
        `Enable the "overwriteExisting" setting or clean up numbered files.`
    );
}

/**
 * Fill in the start of an `outputDirectory` setting, without vscode.
 *
 * A leading `~`, alone or before `/` or `\`, becomes the home folder. A leading
 * `${workspaceFolder}`, alone or before `/` or `\`, becomes a path relative to
 * the workspace folder, so that it gives the same results as the relative
 * setting; `hasWorkspace` says whether the file is in an open folder, and a
 * `${workspaceFolder}` outside every folder is refused. Any other `${` is
 * refused. Everything else stays as it is, `~name` too.
 */
export function expandOutputDirectory(setting: string, home: string, hasWorkspace: boolean): string {
    const folder = /^\$\{workspaceFolder\}(?:$|[/\\]+)/.exec(setting);
    const rest = folder ? setting.slice(folder[0].length) : setting;
    if (rest.includes('${')) {
        throw new Error('markitdown.outputDirectory: only ~ and ${workspaceFolder} at the start are filled in.');
    }
    if (!folder) { return setting.replace(/^~(?=$|[/\\])/, () => home); }
    if (!hasWorkspace) {
        throw new Error('markitdown.outputDirectory uses ${workspaceFolder}, and this file is in no open folder.');
    }
    return rest || '.';
}

/**
 * Key for tracking paths a batch has already written. Windows and macOS file
 * systems usually ignore case, so Report.md and report.md are one file there.
 * macOS also takes both ways of writing an accent (NFC, NFD) for the same name.
 */
export function claimKey(outputPath: string, platform: string = process.platform): string {
    if (platform === 'darwin') { return outputPath.normalize('NFC').toLowerCase(); }
    return platform === 'win32' ? outputPath.toLowerCase() : outputPath;
}

/**
 * Resolve the configured output directory. Empty = next to the source file.
 * Relative paths are taken from the workspace folder holding the file, or the
 * file's own directory when it is outside any workspace.
 */
export function resolveOutputDir(setting: string, inputPath: string, workspaceRoot: string | undefined): string | undefined {
    if (!setting) { return undefined; }
    if (path.isAbsolute(setting)) { return setting; }
    return path.join(workspaceRoot ?? path.dirname(inputPath), setting);
}

/** What the path rule needs to know about the source and the folders around it. */
export interface OwnResultInput {
    /** Absolute path of the source file. */
    inputPath: string;
    /** The setting `outputDirectory`; empty for next to the source. */
    setting: string;
    /** The workspace folder holding the source, when there is one. */
    workspaceRoot?: string;
    /** Every open folder with its OWN expanded setting; `undefined` when it cannot be filled in, which counts as writing nowhere. */
    folders: Array<{ root: string; setting?: string }>;
    /** Supported files in the source's folder, as the folder lists them. Empty when it couldn't be listed. */
    names: string[];
    /** The source's folder could be listed. */
    folderListed: boolean;
    /** Keys (claimKey) of output paths this batch already claimed. */
    claimed: Set<string>;
}

export interface OwnResult {
    /** The .md path the rule gives this source. */
    path: string;
    /** False where the path can't tell this source from another: the caller checks the disk and takes a number. */
    own: boolean;
}

/** True where `inner` is `outer` itself or lies below it. */
function within(outer: string, inner: string): boolean {
    const rel = path.relative(claimKey(path.resolve(outer)), claimKey(path.resolve(inner)));
    return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/**
 * With `overwriteExisting` on, the path alone says whose result a .md file is: the path this
 * returns may be replaced, because only this source writes there. Where the path can't tell
 * sources apart, `own` is false and nothing is replaced without a look at the disk.
 *
 * The name is `name.md`, or the full file name `name.pdf.md` when another supported file in the
 * source's folder wants the same one (same stem, or `report.pdf` beside `report.pdf.html`).
 * Under `outputDirectory` the source's path below its workspace folder is kept, and the
 * workspace folder's name comes first whenever the folder can serve another project too: an
 * absolute setting, or a relative one that leads out of the workspace folder.
 */
export function ownResultPath(input: OwnResultInput): OwnResult {
    const { inputPath, setting, workspaceRoot, folders, folderListed, claimed } = input;
    const sourceDir = path.dirname(inputPath);
    const stem = path.basename(inputPath, path.extname(inputPath));
    const stemKey = claimKey(stem);
    const fullKey = claimKey(path.basename(inputPath));

    // The name: name.md, unless another supported file in the folder would want it too.
    // The folder can list the source in other case or with other accents than it was asked for.
    const asked = path.basename(inputPath);
    const listed = input.names.includes(asked);
    const rival = input.names.filter(n => listed ? n !== asked : claimKey(n) !== fullKey).some(name => {
        const otherStem = claimKey(path.basename(name, path.extname(name)));
        return otherStem === stemKey || otherStem === fullKey || claimKey(name) === stemKey;
    });
    const base = `${rival ? path.basename(inputPath) : stem}.md`;

    let dir: string;
    let own = folderListed; // an unseen neighbour could want the same name
    if (!setting) {
        dir = sourceDir;
    } else {
        const absolute = path.isAbsolute(setting);
        const root = workspaceRoot ?? sourceDir;
        // The setting as a folder, before the source's own path is added.
        const out = absolute ? setting : path.resolve(root, setting);
        if (!workspaceRoot) {
            // Outside every workspace folder a relative setting is taken from the file's own folder,
            // so only the source's neighbours reach it. A full path can hold anyone's results.
            own = own && !absolute && within(sourceDir, out);
            dir = out;
        } else if (absolute || !within(root, out)) {
            // Shared with other projects potentially: the workspace folder's name comes first.
            dir = path.join(out, path.basename(path.resolve(root)), path.relative(root, sourceDir));
        } else {
            dir = path.join(out, path.relative(root, sourceDir));
        }
    }

    const result = path.join(dir, base);
    // A path this batch claimed is another source's.
    if (claimed.has(claimKey(result))) { own = false; }
    // Another open folder could write into this result's directory: then the path can't tell them apart.
    const ownFolder = workspaceRoot ?? sourceDir;
    const resultDir = path.dirname(result);
    for (const other of folders) {
        if (claimKey(path.resolve(other.root)) === claimKey(path.resolve(ownFolder))) { continue; } // this file's own folder
        if (other.setting === undefined) { continue; } // it cannot be filled in: it writes nowhere
        const start = resultStart({ root: other.root, setting: other.setting });
        if (!within(start, resultDir)) { continue; }
        // It could write there when the source folder that would belong to it lies in that workspace
        // folder, in the innermost one when they are nested.
        const sourceFolder = path.resolve(other.root, path.relative(claimKey(path.resolve(start)), claimKey(resultDir)));
        const innermost = folders
            .filter(g => within(g.root, sourceFolder))
            .sort((a, b) => path.resolve(b.root).length - path.resolve(a.root).length)[0];
        if (innermost && claimKey(path.resolve(innermost.root)) === claimKey(path.resolve(other.root))) {
            own = false;
            break;
        }
    }
    return { path: result, own };
}

/**
 * Where a folder's results start: its setting as a folder, plus its name where
 * the rule puts the name first; with an empty setting, at its root.
 */
function resultStart(folder: { root: string; setting: string }): string {
    if (!folder.setting) { return folder.root; }
    const absolute = path.isAbsolute(folder.setting);
    const out = absolute ? folder.setting : path.resolve(folder.root, folder.setting);
    return (absolute || !within(folder.root, out))
        ? path.join(out, path.basename(path.resolve(folder.root)))
        : out;
}
