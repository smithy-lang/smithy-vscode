import * as assert from 'node:assert';
import { sep } from 'node:path';
import { after, before, suite, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';

import {
    getDocUri,
    RESTART_TIMEOUT_MS,
    trackServerRestarts,
    waitFor,
    waitForPublishedDiagnostics,
    vscode,
} from '../helper.ts';

// Each test after the first changes smithy.server.javaHome from the value the previous test left.
suite('java-home', function () {
    const mainUri = getDocUri(import.meta.dirname, 'main.smithy');
    // The Java installation settings.ts set.
    let javaHome: string;

    let restarts: ReturnType<typeof trackServerRestarts>;

    const setJavaHome = (value: string | undefined) =>
        vscode.workspace.getConfiguration('smithy').update('server.javaHome', value, vscode.ConfigurationTarget.Global);

    const setVersion = (value: string) =>
        vscode.workspace.getConfiguration('smithy').update('server.version', value, vscode.ConfigurationTarget.Global);

    before(async () => {
        javaHome = vscode.workspace.getConfiguration('smithy').get<string>('server.javaHome')!;
        assert.ok(javaHome, 'settings.ts should set smithy.server.javaHome for this suite');
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(mainUri));
        await waitForPublishedDiagnostics(mainUri);

        restarts = trackServerRestarts(mainUri);
    });

    after(() => restarts?.dispose());

    test('Should run the language server with smithy.server.javaHome', async () => {
        assert.deepStrictEqual(vscode.languages.getDiagnostics(mainUri), []);
    });

    test('Should keep the server running when changed to the same path with a trailing separator', async () => {
        const since = restarts.stops;
        await setJavaHome(javaHome + sep);
        await setTimeout(3000);
        assert.equal(restarts.stops, since);
        assert.ok(restarts.published);
    });

    test('Should keep the server running when changed to a path with no java executable', async (t) => {
        const since = restarts.stops;
        // Restored automatically when the test finishes.
        const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);
        await setJavaHome(`${javaHome}-missing`);
        await waitFor('the error message', () => showErrorMessage.mock.callCount() > 0, RESTART_TIMEOUT_MS);
        assert.match(
            String(showErrorMessage.mock.calls[0].arguments[0]),
            /smithy\.server\.javaHome is set to .*-missing, but .* doesn't exist\./
        );
        // Let a stop that happened before the message reach the listener.
        await setTimeout(500);
        assert.equal(restarts.stops, since);
        assert.ok(restarts.published);
    });

    test('Should keep the server running when changed back to its path after a failed change', async () => {
        const since = restarts.stops;
        await setJavaHome(javaHome);
        await setTimeout(3000);
        assert.equal(restarts.stops, since);
        assert.ok(restarts.published);
    });

    test('Should restart the server when removed', async () => {
        const since = restarts.stops;
        await setJavaHome(undefined);
        await restarts.waitForRestarts(since, 1);
    });

    test('Should restart the server when set', async () => {
        const since = restarts.stops;
        await setJavaHome(javaHome);
        await restarts.waitForRestarts(since, 1);
    });

    test('Should restart the server without resolving latest.release again', async (t) => {
        const fetch = globalThis.fetch;
        const releaseRequests: string[] = [];
        // Restored automatically when the test finishes.
        t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
            const url = input instanceof Request ? input.url : input.toString();
            if (url.startsWith('https://github.com/smithy-lang/smithy-language-server/releases/')) {
                releaseRequests.push(url);
                throw new TypeError('fetch failed');
            }
            return fetch(input, init);
        });
        const since = restarts.stops;
        // latest.release can't be resolved, so it falls back to the installed version, which is running.
        await setVersion('latest.release');
        await waitFor('latest.release to be resolved', () => releaseRequests.length > 0, RESTART_TIMEOUT_MS);
        await setTimeout(500);
        assert.equal(restarts.stops, since);

        releaseRequests.length = 0;
        await setJavaHome(undefined);
        await restarts.waitForRestarts(since, 1);
        assert.deepStrictEqual(releaseRequests, []);
    });
});
