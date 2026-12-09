import { cpSync, readdirSync, rmSync } from 'fs';
import { basename, delimiter, resolve } from 'path';
import * as assert from 'assert';

// Runs the language server by name from a directory on PATH, outside the extension's install directory.
export default function settings({ testDataPath, userDataDir }: { testDataPath: string; userDataDir: string }) {
    copyLanguageServer(userDataDir, installDir(testDataPath));
    // DIAG: which launch scripts the release zip has, to check #276 on Windows.
    console.error(`DIAG bin: ${readdirSync(resolve(installDir(testDataPath), 'bin')).join(', ')}`);
    return {
        // DIAG: the name without an extension on every platform, to reproduce #276 on Windows.
        'smithy.server.executable': 'smithy-language-server',
        // Both are ignored because smithy.server.executable is set. On their own, each makes activation reject.
        'smithy.server.version': '0.1',
        'smithy.server.javaHome': resolve(testDataPath, 'server-executable-java-home-missing'),
    };
}

export function env({ testDataPath }: { testDataPath: string }) {
    // On Windows, the variable is usually named Path.
    const name = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
    return { [name]: [resolve(installDir(testDataPath), 'bin'), process.env[name]].join(delimiter) };
}

function installDir(testDataPath: string): string {
    return resolve(testDataPath, 'server-executable');
}

// Copies the language server that the activation suite installed to `installDir`.
function copyLanguageServer(userDataDir: string, installDir: string): string {
    const installRoot = resolve(
        userDataDir,
        'User',
        'globalStorage',
        'smithy.smithy-vscode-extension',
        'language-server'
    );
    const versions = readdirSync(installRoot).filter((name) => /^\d+\.\d+\.\d+$/.test(name));
    assert.ok(versions.length > 0, `No language server installed in ${installRoot}`);
    const newest = versions.sort(new Intl.Collator(undefined, { numeric: true }).compare).at(-1)!;
    rmSync(installDir, { recursive: true, force: true });
    cpSync(resolve(installRoot, newest), installDir, {
        recursive: true,
        // Skip the extension's markers for running servers.
        filter: (source) => !basename(source).startsWith('.in-use-'),
    });
    return installDir;
}
