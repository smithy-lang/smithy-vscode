import { cpSync, readdirSync, rmSync } from 'fs';
import { basename, resolve } from 'path';
import * as assert from 'assert';

// Runs the language server from a launch script outside the extension's install directory.
export default function settings({ testDataPath, userDataDir }: { testDataPath: string; userDataDir: string }) {
    const installDir = copyLanguageServer(userDataDir, resolve(testDataPath, 'server-executable'));
    const launchScript = process.platform === 'win32' ? 'smithy-language-server.bat' : 'smithy-language-server';
    return {
        'smithy.server.executable': resolve(installDir, 'bin', launchScript),
        // Both are ignored because smithy.server.executable is set. On their own, each makes activation reject.
        'smithy.server.version': '0.1',
        'smithy.server.javaHome': resolve(testDataPath, 'server-executable-java-home-missing'),
    };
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
