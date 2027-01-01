// Pure helpers, no vscode import, so they can be tested in plain Node.
import * as fs from 'fs';
import * as os from 'os';

/**
 * Oldest Python markitdown 0.1.x supports. There is deliberately no upper
 * bound: newer markitdown releases cap requires-python (0.1.8+ say <3.15) but
 * 0.1.6/0.1.7 do not, so pip picks a compatible release on new Pythons.
 */
export const MIN_PYTHON: [number, number] = [3, 10];

/** Parse `Python 3.14.6` (stdout, or stderr on old interpreters) into [major, minor]. */
export function parsePythonVersion(output: string): [number, number] | null {
    const m = output.match(/Python\s+(\d+)\.(\d+)/);
    return m ? [parseInt(m[1], 10), parseInt(m[2], 10)] : null;
}

export function isSupportedPython(v: [number, number] | null): boolean {
    if (!v) { return false; }
    return v[0] > MIN_PYTHON[0] || (v[0] === MIN_PYTHON[0] && v[1] >= MIN_PYTHON[1]);
}

/** What decides which prebuilt packages fit. */
export interface System {
    os: string;
    /** `x64` or `arm64`; any other value has no onnxruntime package. */
    arch: string;
    musl: boolean;
    /** Kernel version; on macOS 23 is macOS 14. */
    release: string;
}

/** The system VS Code runs on, for when there is no Python to ask. */
export function thisSystem(): System {
    return {
        os: process.platform,
        arch: process.arch,
        musl: process.platform === 'linux' && fs.existsSync('/etc/alpine-release'),
        release: os.release(),
    };
}

/**
 * Asks an interpreter what it was built for: it can differ from VS Code (a
 * 32-bit Python on 64-bit Windows, an x64 one on Windows ARM). On Windows
 * os.uname does not exist and platform.machine() names the computer instead.
 */
export const SYSTEM_QUERY = [
    'import os, sys, sysconfig',
    'arch = sysconfig.get_platform() if sys.platform == "win32" else os.uname().machine',
    'libc = str(sysconfig.get_config_var("SOABI")) + str(sysconfig.get_config_var("HOST_GNU_TYPE"))',
    'print("SYSTEM", sys.platform, arch, 64 if sys.maxsize > 2**32 else 32, "musl" if "musl" in libc else "-")',
].join('; ');

/** Read SYSTEM_QUERY's answer; without one, assume the system VS Code runs on. */
export function parseSystem(output: string): System {
    const here = thisSystem();
    const m = output.match(/^SYSTEM (\S+) (\S+) (\d+) (\S+)/m);
    if (!m) { return here; }
    const arch = /arm64|aarch64/i.test(m[2]) ? 'arm64' : /amd64|x86_64/i.test(m[2]) ? 'x64' : m[2];
    return { os: m[1], arch: m[3] === '32' ? '32-bit' : arch, musl: m[4] === 'musl', release: here.release };
}

/**
 * Newest Python every markitdown dependency ships wheels for. Above it the
 * install can fail outright (onnxruntime, via magika, had no cp315 wheel as of
 * 1.32.0), so such interpreters are tried last, not refused. Raise this when
 * onnxruntime publishes wheels for the next minor. Its last release for Intel
 * Macs (1.23.2) ends at 3.13, and its 3.14 wheels need macOS 14.
 */
export function newestWithWheels(system: System): [number, number] {
    const oldMac = system.os === 'darwin' && (system.arch === 'x64' || parseInt(system.release, 10) < 23);
    return oldMac ? [3, 13] : [3, 14];
}

/** Windows on ARM has no onnxruntime, numpy or pandas wheels for 3.10. */
function oldestWithWheels(system: System): [number, number] {
    return system.os === 'win32' && system.arch === 'arm64' ? [3, 11] : MIN_PYTHON;
}

/** "3.10 to 3.14": the Pythons to name to a person on this system. */
export function supportedRange(system: System = thisSystem()): string {
    return `${oldestWithWheels(system).join('.')} to ${newestWithWheels(system).join('.')}`;
}

/** No Python at all has the packages on this system: why, or null when some do. */
export function whyNoPackages(system: System): string | null {
    if (system.musl) {
        return 'onnxruntime, which markitdown needs, has no package for Alpine Linux and other systems built on musl.';
    }
    if (system.arch === '32-bit') {
        return 'onnxruntime, which markitdown needs, has no package for 32-bit Python.';
    }
    if (system.arch !== 'x64' && system.arch !== 'arm64') {
        return `onnxruntime, which markitdown needs, has no package for this processor (${system.arch}).`;
    }
    return null;
}

/**
 * Where a person gets a Python that works here, or null when none does.
 * Release pages, not /downloads/ (3.15 today) and not /downloads/latest/:
 * from a version's third year on its newest release is source only, without an
 * installer (3.13.18 is). python.org has no installer for Linux at all.
 */
export function pythonDownload(system: System = thisSystem()): { label: string; url: string } | null {
    if (system.os !== 'win32' && system.os !== 'darwin') {
        return whyNoPackages(system) ? null : { label: 'Install uv', url: 'https://docs.astral.sh/uv/getting-started/installation/' };
    }
    const release = newestWithWheels(system)[1] === 13 ? 'python-31317' : 'python-31411';
    return { label: 'Install Python', url: `https://www.python.org/downloads/release/${release}/` };
}

/**
 * The Python uv builds with, whatever else is installed: uv reuses a matching
 * install or downloads one. Pinning a tested version keeps the user's own
 * Python (often the newest release) out of the build. Move it forward once CI
 * passes on the newer version.
 */
export const UV_PYTHON = '3.13';

export function hasKnownWheels(v: [number, number] | null, system: System = thisSystem()): boolean {
    if (!isSupportedPython(v) || whyNoPackages(system)) { return false; }
    const code = ([major, minor]: [number, number]) => major * 1000 + minor;
    return code(v!) >= code(oldestWithWheels(system)) && code(v!) <= code(newestWithWheels(system));
}

/** Stable reorder: supported Pythons with known wheels first, the others after. */
export function rankByWheels<T>(items: T[], version: (item: T) => [number, number] | null, system?: (item: T) => System): T[] {
    const supported = items.filter(i => isSupportedPython(version(i)));
    const known = (i: T) => hasKnownWheels(version(i), system?.(i));
    return [...supported.filter(known), ...supported.filter(i => !known(i))];
}

/** What stopped pip or uv, as far as its output tells. */
export type InstallFailure = 'network' | 'no-markitdown' | 'disk' | 'other';

const NETWORK = new RegExp([
    'NewConnectionError', 'connection broken by', 'Connection ?(refused|reset|aborted|timed out)', 'Connect(ion)?Timeout', 'ReadTimeout',
    'ProxyError', 'SSLError', 'CERTIFICATE_VERIFY_FAILED', 'Temporary failure in name resolution', 'getaddrinfo failed',
    'error sending request', 'client error \\(Connect\\)', 'dns error', 'Failed to (fetch|download)(?! and build)',
].join('|'), 'i');

export function installFailure(output: string): InstallFailure {
    if (/No space left on device|not enough space on the disk|os error (28|112)\b/i.test(output)) { return 'disk'; }
    // pip ends with this line for any package, so the name decides who is missing.
    const missing = output.match(/satisfies the requirement ([\w-]+)[^\n]*\(from versions:\s*(?:none)?\s*\)/i);
    if (missing && missing[1].toLowerCase() !== 'markitdown') { return 'other'; }
    if (NETWORK.test(output)) { return 'network'; }
    return missing ? 'no-markitdown' : 'other';
}
