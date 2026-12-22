import { cpSync, readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import * as assert from 'node:assert';

// Runs the language server with a Java installation outside its own directory.
export default function settings({ testDataPath, userDataDir }: { testDataPath: string; userDataDir: string }) {
    const { javaHome, version } = copyJavaRuntime(userDataDir, resolve(testDataPath, 'java-home'));
    // Pinned to the installed version, so getServer doesn't resolve latest.release over the network.
    return { 'smithy.server.javaHome': javaHome, 'smithy.server.version': version };
}

// Copies the Java runtime included in the language server download, which the shared run
// installed, to `javaHome`.
function copyJavaRuntime(userDataDir: string, javaHome: string): { javaHome: string; version: string } {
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
    rmSync(javaHome, { recursive: true, force: true });
    for (const dir of ['bin', 'conf', 'lib']) {
        cpSync(resolve(installRoot, newest, dir), resolve(javaHome, dir), { recursive: true });
    }
    return { javaHome, version: newest };
}
