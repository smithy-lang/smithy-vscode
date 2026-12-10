import { after, before, suite, test, type TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import * as assert from 'assert';
import { existsSync, writeFileSync } from 'fs';
import { join, relative } from 'path';
import { getDocUri, waitFor, waitForPublishedDiagnostics, vscode } from '../helper.ts';

// A restart takes a few seconds, since the language server is already installed.
const RESTART_TIMEOUT_MS = 30_000;

// Each test after the first changes a setting from the value the previous test left.
suite('server-executable', function () {
    const mainUri = getDocUri(import.meta.dirname, 'main.smithy');

    // The executable settings.ts set.
    let executable: string;
    // The bin directory and version of the language server copy that settings.ts made.
    let bin: string;
    let installedVersion: string;

    // Times at which the language server stopped. The client clears its diagnostics when the server
    // stops, and the new server publishes them again once it starts.
    const stops: number[] = [];
    // Whether the listener last saw diagnostics for main.smithy. VS Code delays diagnostics change
    // events by up to 50 ms and merges them, so tests wait on this, not on getDiagnostics().
    let published = true;
    let listener: { dispose(): void } | undefined;

    const isPublished = () => vscode.languages.getDiagnostics().some(([uri]) => uri.toString() === mainUri.toString());
    const update = (setting: string, value: string | undefined) =>
        vscode.workspace.getConfiguration('smithy').update(setting, value, vscode.ConfigurationTarget.Global);

    // Waits until the server has stopped once more and the new server has started.
    const waitForRestart = async (since: number) => {
        await waitFor('a language server restart', () => stops.length > since && published, RESTART_TIMEOUT_MS);
        assert.equal(stops.length, since + 1);
    };

    // Checks that the server doesn't stop within a few seconds.
    const assertKeepsRunning = async (since: number) => {
        await setTimeout(3000);
        assert.equal(stops.length, since);
        assert.ok(isPublished());
    };

    // Sets smithy.server.executable to `value`, and checks that the extension shows `message` and
    // keeps the server running.
    const assertRejected = async (t: TestContext, value: string, message: RegExp) => {
        const since = stops.length;
        // Restored automatically when the test finishes.
        const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);

        await update('server.executable', value);
        await waitFor('the error message', () => showErrorMessage.mock.callCount() > 0, RESTART_TIMEOUT_MS);
        assert.match(String(showErrorMessage.mock.calls[0].arguments[0]), message);

        // Let a stop that happened before the message reach the listener.
        await setTimeout(500);
        assert.equal(stops.length, since);
        assert.ok(isPublished());
    };

    before(async () => {
        executable = vscode.workspace.getConfiguration('smithy').get<string>('server.executable')!;
        bin = process.env.SERVER_EXECUTABLE_BIN!;
        installedVersion = process.env.SERVER_EXECUTABLE_VERSION!;
        assert.ok(
            bin && installedVersion,
            'settings.ts should set SERVER_EXECUTABLE_BIN and SERVER_EXECUTABLE_VERSION'
        );

        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(mainUri));
        await waitForPublishedDiagnostics(mainUri);

        listener = vscode.languages.onDidChangeDiagnostics(() => {
            if (published && !isPublished()) {
                stops.push(Date.now());
            }
            published = isPublished();
        });
    });

    after(() => listener?.dispose());

    test('Should run smithy.server.executable by name from PATH, ignoring smithy.server.version and smithy.server.javaHome', async () => {
        assert.match(executable, /^smithy-language-server(\.bat)?$/);
        assert.equal(vscode.workspace.getConfiguration('smithy').get('server.version'), '0.1');
        assert.ok(vscode.workspace.getConfiguration('smithy').get('server.javaHome'));

        assert.deepStrictEqual(vscode.languages.getDiagnostics(mainUri), []);
    });

    test('Should keep the server running when smithy.server.version changes', async () => {
        const since = stops.length;
        // An installed version, so the later removal of smithy.server.executable doesn't resolve
        // latest.release over the network.
        await update('server.version', installedVersion);
        await assertKeepsRunning(since);
    });

    test('Should keep the server running when smithy.server.javaHome changes', async () => {
        const since = stops.length;
        await update('server.javaHome', undefined);
        await assertKeepsRunning(since);
    });

    test("Should keep the server running when changed to an executable that doesn't exist", async (t) => {
        await assertRejected(
            t,
            `missing-${executable}`,
            /smithy\.server\.executable is set to missing-smithy-language-server(\.bat)?, but it isn't on PATH\./
        );
    });

    test('Should keep the server running when changed to a directory', async (t) => {
        await assertRejected(t, bin, /smithy\.server\.executable is set to .*bin, but it is a directory\./);
    });

    test(
        'Should keep the server running when changed to a file without execute permission',
        { skip: process.platform === 'win32' && 'Windows has no execute permission' },
        async (t) => {
            const file = join(bin, 'not-executable');
            writeFileSync(file, '#!/bin/sh\n', { mode: 0o644 });
            await assertRejected(
                t,
                file,
                /smithy\.server\.executable is set to .*not-executable, but it isn't executable\./
            );
        }
    );

    test(
        'Should keep the server running when changed to a name on PATH without execute permission',
        { skip: process.platform === 'win32' && 'Windows has no execute permission' },
        async (t) => {
            // bin is on PATH.
            writeFileSync(join(bin, 'not-executable-on-path'), '#!/bin/sh\n', { mode: 0o644 });
            await assertRejected(
                t,
                'not-executable-on-path',
                /smithy\.server\.executable is set to not-executable-on-path, but it isn't executable\./
            );
        }
    );

    test(
        'Should keep the server running when changed to a name without .com or .exe on Windows',
        { skip: process.platform !== 'win32' && 'spawn runs names without an extension on this platform' },
        async (t) => {
            // Windows doesn't run a file without an extension, such as the launch script for other platforms.
            const file = join(bin, 'smithy-language-server');
            if (!existsSync(file)) {
                writeFileSync(file, '');
            }
            await assertRejected(
                t,
                'smithy-language-server',
                /smithy\.server\.executable is set to smithy-language-server, but it isn't on PATH\./
            );
        }
    );

    test('Should keep the server running when changed back to its executable after a failed change', async () => {
        const since = stops.length;
        await update('server.executable', executable);
        await assertKeepsRunning(since);
    });

    test('Should restart the server with the downloaded language server when removed', async () => {
        const since = stops.length;
        await update('server.executable', undefined);
        await waitForRestart(since);
    });

    test('Should restart the server when set to an absolute path', async () => {
        const since = stops.length;
        await update('server.executable', join(bin, executable));
        await waitForRestart(since);
    });

    test('Should restart the server when set to a path relative to the workspace folder', async () => {
        const since = stops.length;
        const workspaceFolder = vscode.workspace.workspaceFolders![0].uri.fsPath;
        await update('server.executable', relative(workspaceFolder, join(bin, executable)));
        await waitForRestart(since);
    });
});
