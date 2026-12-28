import * as assert from 'node:assert';
import { cpSync, readdirSync, rmSync } from 'node:fs';
import { basename, delimiter, resolve } from 'node:path';

// Runs the language server by name from a directory on PATH, outside the extension's install directory.
export default function settings({ testDataPath, userDataDir }: { testDataPath: string; userDataDir: string }) {
    copyLanguageServer(userDataDir, installDir(testDataPath));
    return {
        // On Windows, this runs smithy-language-server.bat.
        'smithy.server.executable': 'smithy-language-server',
        // Both are ignored because smithy.server.executable is set. On their own, each makes activation reject.
        'smithy.server.version': '0.1',
        'smithy.server.javaHome': resolve(testDataPath, 'server-executable-java-home-missing'),
    };
}

// Puts the copy's bin directory on PATH, and passes it and the copy's version to the tests.
export function env({ testDataPath, userDataDir }: { testDataPath: string; userDataDir: string }) {
    const bin = resolve(installDir(testDataPath), 'bin');
    // On Windows, the variable is usually named Path.
    const name = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
    return {
        [name]: [bin, process.env[name]].join(delimiter),
        SERVER_EXECUTABLE_BIN: bin,
        SERVER_EXECUTABLE_VERSION: newestInstalledVersion(userDataDir),
    };
}

function installDir(testDataPath: string): string {
    return resolve(testDataPath, 'server-executable');
}

// Copies the newest language server installed, by the shared run, to `installDir`.
function copyLanguageServer(userDataDir: string, installDir: string): string {
    rmSync(installDir, { recursive: true, force: true });
    cpSync(resolve(installRoot(userDataDir), newestInstalledVersion(userDataDir)), installDir, {
        recursive: true,
        // Skip the extension's markers for running servers.
        filter: (source) => !basename(source).startsWith('.in-use-'),
    });
    return installDir;
}

export function newestInstalledVersion(userDataDir: string): string {
    const versions = readdirSync(installRoot(userDataDir)).filter((name) => /^\d+\.\d+\.\d+$/.test(name));
    assert.ok(versions.length > 0, `No language server installed in ${installRoot(userDataDir)}`);
    return versions.sort(new Intl.Collator(undefined, { numeric: true }).compare).at(-1)!;
}

export function installRoot(userDataDir: string): string {
    return resolve(userDataDir, 'User', 'globalStorage', 'smithy.smithy-vscode-extension', 'language-server');
}
