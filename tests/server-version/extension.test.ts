import * as assert from 'node:assert';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, suite, test, type TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

import {
    getDocUri,
    LATEST_RELEASE_TIMEOUT_MS,
    readSmithyLog,
    RESTART_TIMEOUT_MS,
    trackServerRestarts,
    waitFor,
    waitForPublishedDiagnostics,
    vscode,
} from '../helper.ts';

const LATEST_RELEASE = 'latest.release';

// Each test changes smithy.server.version from the value the previous test left.
suite('server-version', function () {
    const mainUri = getDocUri(import.meta.dirname, 'main.smithy');
    // The version settings.ts pinned, which is older than latest.release. The extension installs it
    // when it activates.
    let installedVersion: string;
    // The version latest.release resolves to, which settings.ts passes. Later tests assume it's the
    // newest version, which fails if GitHub marks an older release as latest.
    let newestVersion: string;

    let restarts: ReturnType<typeof trackServerRestarts>;

    const setVersion = (version: string | undefined) =>
        vscode.workspace
            .getConfiguration('smithy')
            .update('server.version', version, vscode.ConfigurationTarget.Global);

    const releasesFeedUrl = 'https://github.com/smithy-lang/smithy-language-server/releases.atom';

    const feedOf = (tags: string[]) =>
        `<feed xmlns="http://www.w3.org/2005/Atom">${tags
            .map((tag) => `<entry><id>tag:github.com,2008:Repository/318516123/${tag}</id></entry>`)
            .join('')}</feed>`;

    // The URL that fetch requests for `input`.
    const urlOf = (input: string | URL | Request) => (input instanceof Request ? input.url : String(input));

    // Answers requests for the releases feed with `respond`, and passes other requests through.
    // Restored automatically when the test finishes.
    const stubReleasesFeed = (t: TestContext, respond: (init?: RequestInit) => Promise<Response>) => {
        const fetch = globalThis.fetch;
        t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) =>
            urlOf(input) === releasesFeedUrl ? respond(init) : fetch(input, init)
        );
    };

    before(async () => {
        installedVersion = vscode.workspace.getConfiguration('smithy').get<string>('server.version')!;
        assert.notEqual(installedVersion, LATEST_RELEASE, 'settings.ts should pin smithy.server.version');
        assert.ok(process.env.LSP_VERSION, 'settings.ts should pass LSP_VERSION');
        newestVersion = process.env.LSP_VERSION;
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(mainUri));
        await waitForPublishedDiagnostics(mainUri);

        restarts = trackServerRestarts(mainUri);
    });

    after(() => restarts?.dispose());

    test('Should restart the server when changed to latest.release', async () => {
        const since = restarts.stops;
        await setVersion(LATEST_RELEASE);
        await restarts.waitForRestarts(since, 1, LATEST_RELEASE_TIMEOUT_MS);
    });

    test('Should restart again when changed during a restart', async () => {
        const since = restarts.stops;
        await setVersion(installedVersion);
        await waitFor('the server to stop', () => restarts.stops > since, RESTART_TIMEOUT_MS);
        await setVersion(LATEST_RELEASE);

        // The second restart can stop the server before it publishes diagnostics, which leaves no
        // stop to count. So wait for diagnostics to settle, and rely on 'Should restart the server
        // when changed to a supported version', which times out if the second restart didn't switch to
        // latest.release.
        await waitFor(
            'the language server to restart and settle',
            () => restarts.stops > since && restarts.published && Date.now() - restarts.lastChange >= 2000,
            LATEST_RELEASE_TIMEOUT_MS
        );
        assert.ok(restarts.stops <= since + 2, `stopped ${restarts.stops - since} times`);
    });

    // Run before any picker fetch succeeds, so there are no stored versions. Each test opens the picker
    // from latest.release and leaves it there.
    suite('Version picker without stored versions', () => {
        const getVersion = () => vscode.workspace.getConfiguration('smithy').get('server.version');

        test("Should show an error when the releases feed can't be fetched", async (t) => {
            stubReleasesFeed(t, async () => {
                throw new TypeError('fetch failed');
            });
            const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);
            const showQuickPick = t.mock.method(vscode.window, 'showQuickPick', async () => undefined);

            await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            assert.equal(showQuickPick.mock.callCount(), 0);
            assert.deepEqual(
                showErrorMessage.mock.calls.map((call) => call.arguments[0]),
                ['Could not fetch Smithy Language Server versions from GitHub releases.']
            );
            assert.equal(getVersion(), LATEST_RELEASE);
        });

        test("Should show an error when the releases feed doesn't respond within 30 seconds", async (t) => {
            // Rejects only when the request is aborted, like a connection that never responds.
            stubReleasesFeed(
                t,
                (init) =>
                    new Promise((_, reject) =>
                        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
                    )
            );
            // Shortens the timeout, so the test doesn't wait 30 seconds.
            const timeout = AbortSignal.timeout;
            const timeoutMock = t.mock.method(AbortSignal, 'timeout', () => timeout(100));
            const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);
            const showQuickPick = t.mock.method(vscode.window, 'showQuickPick', async () => undefined);

            // Without a timeout the command never finishes, so wait for the error instead of the command.
            void vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            await waitFor('the error', () => showErrorMessage.mock.callCount() > 0, 5000);
            assert.deepEqual(
                timeoutMock.mock.calls.map((call) => call.arguments),
                [[30_000]]
            );
            assert.equal(showQuickPick.mock.callCount(), 0);
            assert.deepEqual(
                showErrorMessage.mock.calls.map((call) => call.arguments[0]),
                ['Could not fetch Smithy Language Server versions from GitHub releases.']
            );
            assert.equal(getVersion(), LATEST_RELEASE);
        });

        test('Should show an error when the releases feed responds with an error status', async (t) => {
            // A feed body, so the picker would open if the status were ignored.
            stubReleasesFeed(
                t,
                async () =>
                    new Response(feedOf(['0.99.0']), {
                        status: 503,
                        statusText: 'Service Unavailable',
                    })
            );
            const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);
            const showQuickPick = t.mock.method(vscode.window, 'showQuickPick', async () => undefined);

            await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            assert.equal(showQuickPick.mock.callCount(), 0);
            assert.deepEqual(
                showErrorMessage.mock.calls.map((call) => call.arguments[0]),
                ['Could not fetch Smithy Language Server versions from GitHub releases.']
            );
            assert.equal(getVersion(), LATEST_RELEASE);
            await waitFor(
                'the fetch error in the Smithy log',
                () =>
                    readSmithyLog().includes(`${releasesFeedUrl} responded with 503: Service Unavailable`) &&
                    readSmithyLog().includes(
                        "Couldn't fetch or parse the smithy-language-server releases feed: Error: GitHub responded with 503 Service Unavailable"
                    ),
                RESTART_TIMEOUT_MS
            );
        });

        test("Should show an error when the releases feed isn't well-formed XML", async (t) => {
            // A feed cut off before its closing tag, like a response that ended early.
            stubReleasesFeed(t, async () => new Response(feedOf(['0.9.0']).replace('</feed>', '')));
            const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);
            const showQuickPick = t.mock.method(vscode.window, 'showQuickPick', async () => undefined);
            const logLength = readSmithyLog().length;

            await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            assert.equal(showQuickPick.mock.callCount(), 0);
            assert.deepEqual(
                showErrorMessage.mock.calls.map((call) => call.arguments[0]),
                ['Could not fetch Smithy Language Server versions from GitHub releases.']
            );
            assert.equal(getVersion(), LATEST_RELEASE);
            await waitFor(
                'the parse error in the Smithy log',
                () =>
                    readSmithyLog()
                        .slice(logLength)
                        .includes("Couldn't fetch or parse the smithy-language-server releases feed:"),
                RESTART_TIMEOUT_MS
            );
        });

        test("Should show an error when the releases feed isn't an Atom feed", async (t) => {
            // An XHTML page, like a proxy's block page.
            stubReleasesFeed(
                t,
                async () =>
                    new Response('<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Access denied</p></body></html>')
            );
            const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);
            const showQuickPick = t.mock.method(vscode.window, 'showQuickPick', async () => undefined);

            await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            assert.equal(showQuickPick.mock.callCount(), 0);
            assert.deepEqual(
                showErrorMessage.mock.calls.map((call) => call.arguments[0]),
                ['Could not fetch Smithy Language Server versions from GitHub releases.']
            );
            assert.equal(getVersion(), LATEST_RELEASE);
            await waitFor(
                'the parse error in the Smithy log',
                () =>
                    readSmithyLog().includes(
                        "Couldn't fetch or parse the smithy-language-server releases feed: Error: Expected an Atom feed, but the root element is <html>"
                    ),
                RESTART_TIMEOUT_MS
            );
        });

        test('Should not open the picker when the releases feed lists no supported versions', async (t) => {
            stubReleasesFeed(t, async () => new Response(feedOf(['0.3.0', '0.2.4'])));
            const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);
            const showQuickPick = t.mock.method(vscode.window, 'showQuickPick', async () => undefined);

            await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            assert.equal(showQuickPick.mock.callCount(), 0);
            assert.deepEqual(
                showErrorMessage.mock.calls.map((call) => call.arguments[0]),
                ['Found no Smithy Language Server version 0.8.0 or later in GitHub releases.']
            );
            assert.equal(getVersion(), LATEST_RELEASE);
        });
    });

    test('Should restart the server when changed to a supported version', async () => {
        const since = restarts.stops;
        await setVersion(installedVersion);
        // The restart to latest.release in 'Should restart again when changed during a restart' may still be
        // resolving it.
        await restarts.waitForRestarts(since, 1, LATEST_RELEASE_TIMEOUT_MS);
    });

    test('Should keep the server running when changed to an unsupported version', async () => {
        const since = restarts.stops;
        await setVersion('0.1');
        await setTimeout(3000);
        assert.equal(restarts.stops, since);
        assert.ok(restarts.published);
    });

    test('Should restart the server when a version is picked from the unsupported version prompt', async (t) => {
        const since = restarts.stops;
        // Restored automatically when the test finishes.
        t.mock.method(vscode.window, 'showErrorMessage', async () => 'Pick a version');
        let picked: string | undefined;
        t.mock.method(vscode.window, 'showQuickPick', async (items: readonly string[]) => (picked = items[0]));

        // The server runs installedVersion, so picking the newest version restarts it.
        // With no stored versions, the picker waits for the releases feed.
        stubReleasesFeed(t, async () => new Response(feedOf([installedVersion, newestVersion])));

        await setVersion('0.2');
        await restarts.waitForRestarts(since, 1);
        assert.equal(picked, newestVersion);
        assert.equal(vscode.workspace.getConfiguration('smithy').get('server.version'), newestVersion);
    });

    test("Should keep the server running when the version can't be downloaded", async (t) => {
        const since = restarts.stops;
        // A version that was never released, and is well above the minimum, so the extension tries to download it.

        // Restored automatically when the test finishes.
        const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);

        await setVersion('0.99.0');
        await waitFor('the download to fail', () => showErrorMessage.mock.callCount() > 0, RESTART_TIMEOUT_MS);
        assert.deepEqual(
            showErrorMessage.mock.calls.map((call) => call.arguments[0]),
            [
                "Couldn't switch Smithy Language Server to 0.99.0: smithy-language-server 0.99.0 has no GitHub release (404 Not Found)",
            ]
        );
        assert.equal(restarts.stops, since);
        assert.ok(restarts.published);
    });

    test('Should download the version again when Retry is clicked after a failed switch', async (t) => {
        const since = restarts.stops;
        // A version that was never released, and is well above the minimum. Not the previous test's
        // 0.99.0, which is still set, so setting it again wouldn't change the setting.
        const checksumsUrl =
            'https://github.com/smithy-lang/smithy-language-server/releases/download/0.99.1/checksums_sha256.txt';

        // Restored automatically when the test finishes.
        const fetch = globalThis.fetch;
        const requested = t.mock.fn();
        t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) => {
            if (urlOf(input) === checksumsUrl) {
                requested();
            }
            return fetch(input, init);
        });
        let shown = 0;
        const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () =>
            ++shown === 1 ? 'Retry' : undefined
        );

        await setVersion('0.99.1');
        await waitFor('the retry to fail', () => showErrorMessage.mock.callCount() === 2, RESTART_TIMEOUT_MS);
        const error =
            "Couldn't switch Smithy Language Server to 0.99.1: smithy-language-server 0.99.1 has no GitHub release (404 Not Found)";
        assert.deepEqual(
            showErrorMessage.mock.calls.map((call) => call.arguments),
            [
                [error, 'Retry', 'Show Output'],
                [error, 'Retry', 'Show Output'],
            ]
        );
        assert.equal(requested.mock.callCount(), 2);

        assert.equal(restarts.stops, since);
        assert.ok(restarts.published);
    });

    test('Should keep the server running when changed back to its version after a failed switch', async () => {
        const since = restarts.stops;
        await setVersion(newestVersion);
        await setTimeout(3000);
        assert.equal(restarts.stops, since);
        assert.ok(restarts.published);
    });

    test('Should keep the server running without fetching VERSION when Change Language Server Version switches from the latest version to latest.release', async (t) => {
        const since = restarts.stops;
        // Restored automatically when the test finishes.
        const fetch = globalThis.fetch;
        const versionRequested = t.mock.fn();
        t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) => {
            if (urlOf(input).endsWith('/releases/latest/download/VERSION')) {
                versionRequested();
            }
            return fetch(input, init);
        });
        // Pinned to the newest version, so this switches to latest.release without opening the picker.
        await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
        assert.equal(vscode.workspace.getConfiguration('smithy').get('server.version'), LATEST_RELEASE);
        await setTimeout(3000);
        // The first test resolved latest.release less than 24 hours ago.
        assert.equal(versionRequested.mock.callCount(), 0);
        assert.equal(restarts.stops, since);
        assert.ok(restarts.published);
    });

    // Run after the unsupported version prompt's picker stored the versions. Each test opens the picker
    // from latest.release and leaves it there.
    suite('Version picker with stored versions', () => {
        const getVersion = () => vscode.workspace.getConfiguration('smithy').get('server.version');

        // Records the versions that each picker lists, and cancels it. Restored automatically when the
        // test finishes.
        const mockPicker = (t: TestContext) => {
            const listed: (readonly string[])[] = [];
            t.mock.method(vscode.window, 'showQuickPick', async (items: readonly string[]) => {
                listed.push(items);
                return undefined;
            });
            return listed;
        };

        // Opens the picker until it lists `expected`, since each picker lists the versions that the
        // previous one fetched.
        const waitForListed = (listed: (readonly string[])[], expected: string[]) =>
            waitFor(
                `the picker to list ${expected.join(', ')}`,
                async () => {
                    await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
                    return isDeepStrictEqual(listed.at(-1), expected);
                },
                RESTART_TIMEOUT_MS
            );

        test("Should list versions newest first, leaving out versions below 0.8.0 and tags that aren't versions", async (t) => {
            const tags = ['0.9.0', '0.7.0', 'v0.9.1', '0.10.0', '0.9.1-rc.1', '0.8.0', '0.9', '0.2.4'];
            stubReleasesFeed(t, async () => new Response(feedOf(tags)));
            const listed = mockPicker(t);

            await waitForListed(listed, ['0.10.0', '0.9.0', '0.8.0']);
        });

        test("Should list the stored versions when the releases feed can't be fetched", async (t) => {
            stubReleasesFeed(t, async () => {
                throw new TypeError('fetch failed');
            });
            const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);
            const listed = mockPicker(t);
            const logLength = readSmithyLog().length;

            await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            await waitFor(
                'the fetch error in the Smithy log',
                () =>
                    readSmithyLog()
                        .slice(logLength)
                        .includes(
                            "Couldn't fetch or parse the smithy-language-server releases feed: TypeError: fetch failed"
                        ),
                RESTART_TIMEOUT_MS
            );

            await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            assert.deepEqual(listed, [
                ['0.10.0', '0.9.0', '0.8.0'],
                ['0.10.0', '0.9.0', '0.8.0'],
            ]);
            assert.equal(showErrorMessage.mock.callCount(), 0);
        });

        test('Should list the stored versions when the releases feed lists no supported versions', async (t) => {
            let requests = 0;
            stubReleasesFeed(t, async () => {
                requests++;
                return new Response(feedOf(['0.3.0', '0.2.4']));
            });
            const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);
            const listed = mockPicker(t);

            await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            await waitFor('the releases feed request', () => requests === 1, RESTART_TIMEOUT_MS);
            // globalState can briefly return an older value after an update, until VS Code applies the
            // storage change events of earlier updates. So wait for a wrong update to settle.
            await setTimeout(500);

            await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            assert.deepEqual(listed, [
                ['0.10.0', '0.9.0', '0.8.0'],
                ['0.10.0', '0.9.0', '0.8.0'],
            ]);
            assert.equal(showErrorMessage.mock.callCount(), 0);
        });

        test('Should leave smithy.server.version unchanged when the picker is cancelled', async (t) => {
            stubReleasesFeed(t, async () => new Response(feedOf(['0.9.0'])));
            const showQuickPick = t.mock.method(vscode.window, 'showQuickPick', async () => undefined);

            await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            assert.equal(showQuickPick.mock.callCount(), 1);
            assert.equal(getVersion(), LATEST_RELEASE);
        });

        // Leaves newestVersion first in the stored versions, which the next test picks.
        test('Should open the picker without waiting for the releases feed, and list its versions next time', async (t) => {
            // Responds only once the picker opens, so a picker that waits for the feed never opens.
            const { promise: opened, resolve: open } = Promise.withResolvers<void>();
            stubReleasesFeed(t, async () => {
                await opened;
                return new Response(feedOf([installedVersion, newestVersion]));
            });
            const listed = mockPicker(t);

            void vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            await waitFor('the picker to open', () => listed.length > 0, 5000);
            open();

            await waitForListed(listed, [newestVersion, installedVersion]);
        });
    });

    test('Should keep the server running when Change Language Server Version picks the version it runs', async () => {
        const since = restarts.stops;
        let done = false;
        const toggled = Promise.resolve(vscode.commands.executeCommand('smithy.toggleVersionPolicy')).finally(
            () => (done = true)
        );

        // Accept the newest version, which the picker lists first, once the picker opens.
        await waitFor(
            'the version picker to accept a version',
            async () => {
                await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
                await setTimeout(100);
                return done;
            },
            RESTART_TIMEOUT_MS
        );
        await toggled;
        assert.equal(vscode.workspace.getConfiguration('smithy').get('server.version'), newestVersion);
        assert.equal(vscode.workspace.getConfiguration('smithy').inspect('server.version')?.globalValue, newestVersion);
        await setTimeout(3000);
        assert.equal(restarts.stops, since);
        assert.ok(restarts.published);
    });

    // The user setting pins newestVersion, which the server runs. Each test changes the workspace
    // setting from the value the previous test left.
    suite('Workspace setting', () => {
        const inspect = () => vscode.workspace.getConfiguration('smithy').inspect<string>('server.version');

        after(async () => {
            await vscode.workspace
                .getConfiguration('smithy')
                .update('server.version', undefined, vscode.ConfigurationTarget.Workspace);
            rmSync(resolve(import.meta.dirname, 'workspace', '.vscode'), { recursive: true, force: true });
        });

        test('Should pin the version in workspace settings when Change Language Server Version picks one', async (t) => {
            // latest.release resolves to newestVersion, so this doesn't restart the server.
            await vscode.workspace
                .getConfiguration('smithy')
                .update('server.version', LATEST_RELEASE, vscode.ConfigurationTarget.Workspace);
            const since = restarts.stops;

            // Restored automatically when the test finishes.
            t.mock.method(vscode.window, 'showQuickPick', async () => installedVersion);

            await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            assert.equal(inspect()?.workspaceValue, installedVersion);
            assert.equal(inspect()?.globalValue, newestVersion);
            assert.equal(vscode.workspace.getConfiguration('smithy').get('server.version'), installedVersion);
            await restarts.waitForRestarts(since, 1);
        });

        test('Should switch to latest.release in workspace settings when Change Language Server Version runs', async (t) => {
            // The previous test left this pin, so this doesn't restart the server.
            await vscode.workspace
                .getConfiguration('smithy')
                .update('server.version', installedVersion, vscode.ConfigurationTarget.Workspace);
            const since = restarts.stops;

            // Restored automatically when the test finishes. Cancels the picker, which opens if the
            // version isn't pinned.
            const showQuickPick = t.mock.method(vscode.window, 'showQuickPick', async () => undefined);

            await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
            assert.equal(showQuickPick.mock.callCount(), 0);
            assert.equal(inspect()?.workspaceValue, LATEST_RELEASE);
            assert.equal(inspect()?.globalValue, newestVersion);
            assert.equal(vscode.workspace.getConfiguration('smithy').get('server.version'), LATEST_RELEASE);
            await restarts.waitForRestarts(since, 1);
        });
    });

    test('Should run selectors with the restarted server', async (t) => {
        // Restored automatically when the test finishes.
        t.mock.method(vscode.window, 'showInputBox', async () => 'string');
        await vscode.commands.executeCommand('smithy.runSelector');
    });

    test('Should not log the servers it restarted as exiting while starting', async () => {
        // The earlier tests stopped servers that had started.
        const log = await waitFor(
            'a stopped server in the Smithy log',
            () => {
                const log = readSmithyLog();
                return log.includes('Server process exited successfully') && log;
            },
            RESTART_TIMEOUT_MS
        );
        assert.doesNotMatch(log, /while starting/);
    });
});
