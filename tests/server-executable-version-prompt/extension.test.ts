import * as assert from 'node:assert';
import { suite, test, type TestContext } from 'node:test';

import { LATEST_RELEASE_TIMEOUT_MS, RESTART_TIMEOUT_MS, vscode, waitFor } from '../helper.ts';

suite('server-executable-version-prompt', function () {
    const IGNORED_MESSAGE = 'smithy.server.version is ignored while smithy.server.executable is set.';
    const RELEASES_FEED_URL = 'https://github.com/smithy-lang/smithy-language-server/releases.atom';

    const feedOf = (tags: string[]) =>
        `<feed xmlns="http://www.w3.org/2005/Atom">${tags
            .map((tag) => `<entry><id>tag:github.com,2008:Repository/318516123/${tag}</id></entry>`)
            .join('')}</feed>`;

    const userVersion = () => vscode.workspace.getConfiguration('smithy').inspect('server.version')?.globalValue;
    const setVersion = (version: string | undefined) =>
        vscode.workspace
            .getConfiguration('smithy')
            .update('server.version', version, vscode.ConfigurationTarget.Global);
    const setExecutable = (executable: string | undefined) =>
        vscode.workspace
            .getConfiguration('smithy')
            .update('server.executable', executable, vscode.ConfigurationTarget.Global);

    // Answers requests for the releases feed with a fixed list of supported versions, so a failing
    // test that opens the picker does not hit GitHub.
    const stubReleasesFeed = (t: TestContext) => {
        const fetch = globalThis.fetch;
        t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) => {
            const url = input instanceof Request ? input.url : String(input);
            return url === RELEASES_FEED_URL
                ? Promise.resolve(new Response(feedOf(['0.11.0', '0.10.0'])))
                : fetch(input, init);
        });
    };

    test('Should keep smithy.server.version unchanged when Pin a version is clicked after smithy.server.executable is set', async (t) => {
        const executable = process.env.SERVER_EXECUTABLE;
        assert.ok(executable, 'settings.ts should pass SERVER_EXECUTABLE');
        assert.equal(userVersion(), undefined);

        stubReleasesFeed(t);
        const { promise: clickPin, resolve: onClickPin } = Promise.withResolvers<void>();
        let prompted = false;
        const showInformationMessage = t.mock.method(
            vscode.window,
            'showInformationMessage',
            async (...args: unknown[]) => {
                if (!prompted && args.slice(1).includes('Pin a version')) {
                    prompted = true;
                    await clickPin;
                    return 'Pin a version';
                }
                return undefined;
            }
        );
        const showQuickPick = t.mock.method(
            vscode.window,
            'showQuickPick',
            async (items: readonly string[]) => items[0]
        );

        const extension = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        assert.ok(extension);
        assert.ok(!extension.isActive);
        await vscode.workspace.openTextDocument({ language: 'smithy', content: '$version: "2.0"\n' });
        try {
            await waitFor('the version policy prompt', () => prompted, RESTART_TIMEOUT_MS);

            // Set smithy.server.executable while the first-activation prompt is still open.
            await setExecutable(executable);
        } finally {
            onClickPin();
        }

        const ignoredMessageShown = () =>
            showInformationMessage.mock.calls.some((call) => call.arguments[0] === IGNORED_MESSAGE);
        await waitFor(
            'the ignored message or version picker',
            () => ignoredMessageShown() || showQuickPick.mock.callCount() > 0,
            RESTART_TIMEOUT_MS
        );

        await waitFor('the extension to activate', () => extension.isActive);
        await extension.activate();

        assert.equal(userVersion(), undefined);
        assert.equal(showQuickPick.mock.callCount(), 0);
        assert.ok(ignoredMessageShown());
    });

    test('Should keep smithy.server.version unchanged when Pick a version is clicked after smithy.server.executable is set', async (t) => {
        const executable = process.env.SERVER_EXECUTABLE;
        assert.ok(executable, 'settings.ts should pass SERVER_EXECUTABLE');

        stubReleasesFeed(t);
        const { promise: clickPick, resolve: onClickPick } = Promise.withResolvers<void>();
        let prompted = false;
        const showInformationMessage = t.mock.method(vscode.window, 'showInformationMessage', async () => undefined);
        t.mock.method(vscode.window, 'showErrorMessage', async (...args: unknown[]) => {
            if (!prompted && args.slice(1).includes('Pick a version')) {
                prompted = true;
                await clickPick;
                return 'Pick a version';
            }
            return undefined;
        });
        const showQuickPick = t.mock.method(
            vscode.window,
            'showQuickPick',
            async (items: readonly string[]) => items[0]
        );

        try {
            await setExecutable(undefined);
            await setVersion('0.2');
            await waitFor('the unsupported version prompt', () => prompted, LATEST_RELEASE_TIMEOUT_MS);

            // Set smithy.server.executable while the unsupported-version error is still open.
            await setExecutable(executable);
        } finally {
            onClickPick();
        }

        const ignoredMessageShown = () =>
            showInformationMessage.mock.calls.some((call) => call.arguments[0] === IGNORED_MESSAGE);
        await waitFor(
            'the ignored message or version picker',
            () => ignoredMessageShown() || showQuickPick.mock.callCount() > 0,
            RESTART_TIMEOUT_MS
        );

        assert.equal(userVersion(), '0.2');
        assert.equal(showQuickPick.mock.callCount(), 0);
        assert.ok(ignoredMessageShown());
    });
});
