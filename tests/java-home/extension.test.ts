import { after, before, suite, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import * as assert from 'assert';
import { sep } from 'path';
import { getDocUri, waitFor, waitForPublishedDiagnostics, vscode } from '../helper.ts';

// A restart takes a few seconds, since the language server is already installed.
const RESTART_TIMEOUT_MS = 30_000;

// Each test after the first changes smithy.server.javaHome from the value the previous test left.
suite('java-home', function () {
    const mainUri = getDocUri(import.meta.dirname, 'main.smithy');
    // The Java installation settings.ts set.
    let javaHome: string;

    // Times at which the language server stopped. The client clears its diagnostics when the server
    // stops, and the new server publishes them again once it starts.
    const stops: number[] = [];

    // Whether the listener last saw diagnostics for main.smithy. VS Code delays diagnostics change
    // events by up to 50 ms and merges them, so tests wait on this, not on getDiagnostics().
    let published = true;

    let listener: { dispose(): void } | undefined;

    const isPublished = () => vscode.languages.getDiagnostics().some(([uri]) => uri.toString() === mainUri.toString());

    const setJavaHome = (value: string | undefined) =>
        vscode.workspace.getConfiguration('smithy').update('server.javaHome', value, vscode.ConfigurationTarget.Global);

    const setVersion = (value: string) =>
        vscode.workspace.getConfiguration('smithy').update('server.version', value, vscode.ConfigurationTarget.Global);

    // Waits until the server has stopped once more and the new server has started.
    const waitForRestart = async (since: number) => {
        await waitFor('a language server restart', () => stops.length > since && published, RESTART_TIMEOUT_MS);
        assert.equal(stops.length, since + 1);
    };

    before(async () => {
        javaHome = vscode.workspace.getConfiguration('smithy').get<string>('server.javaHome')!;
        assert.ok(javaHome, 'settings.ts should set smithy.server.javaHome for this suite');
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

    test('Should run the language server with smithy.server.javaHome', async () => {
        assert.deepStrictEqual(vscode.languages.getDiagnostics(mainUri), []);
    });

    test('Should keep the server running when changed to the same path with a trailing separator', async () => {
        const since = stops.length;
        await setJavaHome(javaHome + sep);
        await setTimeout(3000);
        assert.equal(stops.length, since);
        assert.ok(isPublished());
    });

    test('Should keep the server running when changed to a path with no java executable', async (t) => {
        const since = stops.length;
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
        assert.equal(stops.length, since);
        assert.ok(isPublished());
    });

    test('Should keep the server running when changed back to its path after a failed change', async () => {
        const since = stops.length;
        await setJavaHome(javaHome);
        await setTimeout(3000);
        assert.equal(stops.length, since);
        assert.ok(isPublished());
    });

    test('Should restart the server when removed', async () => {
        const since = stops.length;
        await setJavaHome(undefined);
        await waitForRestart(since);
    });

    test('Should restart the server when set', async () => {
        const since = stops.length;
        await setJavaHome(javaHome);
        await waitForRestart(since);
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
        const since = stops.length;
        // latest.release can't be resolved, so it falls back to the installed version, which is running.
        await setVersion('latest.release');
        await waitFor('latest.release to be resolved', () => releaseRequests.length > 0, RESTART_TIMEOUT_MS);
        await setTimeout(500);
        assert.equal(stops.length, since);

        releaseRequests.length = 0;
        await setJavaHome(undefined);
        await waitForRestart(since);
        assert.deepStrictEqual(releaseRequests, []);
    });
});
