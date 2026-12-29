import * as assert from 'node:assert';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { after, before, suite, test, type TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';

import {
    getDocUri,
    RESTART_TIMEOUT_MS,
    trackServerRestarts,
    waitFor,
    waitForPublishedDiagnostics,
    vscode,
} from '../helper.ts';

// Each test after the first changes a setting from the value the previous test left.
suite('server-executable', function () {
    const mainUri = getDocUri(import.meta.dirname, 'main.smithy');

    // The executable settings.ts set.
    let executable: string;
    // The bin directory and version of the language server copy that settings.ts made.
    let bin: string;
    let installedVersion: string;

    let restarts: ReturnType<typeof trackServerRestarts>;

    const update = (setting: string, value: string | undefined) =>
        vscode.workspace.getConfiguration('smithy').update(setting, value, vscode.ConfigurationTarget.Global);

    // Checks that the server doesn't stop within a few seconds.
    const assertKeepsRunning = async (since: number) => {
        await setTimeout(3000);
        assert.equal(restarts.stops, since);
        assert.ok(restarts.published);
    };

    // Sets smithy.server.executable to `value`, and checks that the extension shows `message` and
    // keeps the server running.
    const assertRejected = async (t: TestContext, value: string, message: RegExp) => {
        const since = restarts.stops;
        // Restored automatically when the test finishes.
        const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);

        await update('server.executable', value);
        await waitFor('the error message', () => showErrorMessage.mock.callCount() > 0, RESTART_TIMEOUT_MS);
        assert.match(String(showErrorMessage.mock.calls[0].arguments[0]), message);

        // Let a stop that happened before the message reach the listener.
        await setTimeout(500);
        assert.equal(restarts.stops, since);
        assert.ok(restarts.published);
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

        restarts = trackServerRestarts(mainUri);
    });

    after(() => restarts?.dispose());

    test('Should run smithy.server.executable by name from PATH, ignoring smithy.server.version and smithy.server.javaHome', async () => {
        assert.equal(executable, 'smithy-language-server');
        assert.equal(vscode.workspace.getConfiguration('smithy').get('server.version'), '0.1');
        assert.ok(vscode.workspace.getConfiguration('smithy').get('server.javaHome'));

        assert.deepStrictEqual(vscode.languages.getDiagnostics(mainUri), []);
    });

    test('Should keep the server running when smithy.server.version changes', async () => {
        const since = restarts.stops;
        // An installed version, so the later removal of smithy.server.executable doesn't resolve
        // latest.release over the network.
        await update('server.version', installedVersion);
        await assertKeepsRunning(since);
    });

    test('Should keep the server running when smithy.server.javaHome changes', async () => {
        const since = restarts.stops;
        await update('server.javaHome', undefined);
        await assertKeepsRunning(since);
    });

    test("Should keep the server running when changed to an executable that doesn't exist", async (t) => {
        await assertRejected(
            t,
            `missing-${executable}`,
            /smithy\.server\.executable is set to missing-smithy-language-server, but it isn't on PATH\./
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
        'Should keep the server running when changed to a name whose only file has no extension on Windows',
        { skip: process.platform !== 'win32' && 'spawn runs names without an extension on this platform' },
        async (t) => {
            // Windows runs a name only through a file with a PATHEXT extension, and this name has none.
            writeFileSync(join(bin, 'without-extension'), '');
            await assertRejected(
                t,
                'without-extension',
                /smithy\.server\.executable is set to without-extension, but it isn't on PATH\./
            );
        }
    );

    test('Should keep the server running when changed back to its executable after a failed change', async () => {
        const since = restarts.stops;
        await update('server.executable', executable);
        await assertKeepsRunning(since);
    });

    test('Should restart the server with the downloaded language server when removed', async () => {
        const since = restarts.stops;
        await update('server.executable', undefined);
        await restarts.waitForRestarts(since, 1);
    });

    test('Should restart the server when set to an absolute path', async () => {
        const since = restarts.stops;
        await update('server.executable', join(bin, executable));
        await restarts.waitForRestarts(since, 1);
    });

    test('Should restart the server when set to a path relative to the workspace folder', async () => {
        const since = restarts.stops;
        const workspaceFolder = vscode.workspace.workspaceFolders![0].uri.fsPath;
        await update('server.executable', relative(workspaceFolder, join(bin, executable)));
        await restarts.waitForRestarts(since, 1);
    });

    test('Should restart the server when set to a name with a dot', async () => {
        // On Windows, the copy is a .bat file that the name omits.
        const extension = process.platform === 'win32' ? '.bat' : '';
        copyFileSync(join(bin, executable + extension), join(bin, `${executable}-0.11.0${extension}`));

        const since = restarts.stops;
        await update('server.executable', `${executable}-0.11.0`);
        await restarts.waitForRestarts(since, 1);
    });

    test('Should restart the server when set to a path with a dot', async () => {
        const since = restarts.stops;
        const workspaceFolder = vscode.workspace.workspaceFolders![0].uri.fsPath;
        await update('server.executable', relative(workspaceFolder, join(bin, `${executable}-0.11.0`)));
        await restarts.waitForRestarts(since, 1);
    });
});
