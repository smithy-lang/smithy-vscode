import * as assert from 'node:assert';
import { after, before, mock, suite, test } from 'node:test';

import type { LogOutputChannel } from 'vscode';

import { readSmithyLog, RESTART_TIMEOUT_MS, vscode, waitFor } from '../helper.ts';

suite('server-version-download-fails', function () {
    // The Smithy output channel, which the extension creates when the first test activates it.
    let smithyChannel: LogOutputChannel | undefined;

    before(() => {
        const createOutputChannel = vscode.window.createOutputChannel;
        mock.method(vscode.window, 'createOutputChannel', (name: string, options: { log: true }) => {
            const channel = createOutputChannel(name, options);
            if (name === 'Smithy') {
                smithyChannel = channel;
            }
            return channel;
        });
    });

    after(() => mock.restoreAll());

    test("Should show an error with a Retry button when the language server can't be downloaded", async (t) => {
        const checksumsUrl =
            'https://github.com/smithy-lang/smithy-language-server/releases/download/0.99.0/checksums_sha256.txt';

        // Restored automatically when the test finishes.
        const fetch = globalThis.fetch;
        const requested = t.mock.fn();
        t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) => {
            if ((input instanceof Request ? input.url : input.toString()) === checksumsUrl) {
                requested();
            }
            return fetch(input, init);
        });
        let shown = 0;
        const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () =>
            ++shown === 1 ? 'Retry' : undefined
        );

        const ext = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        assert.ok(ext);
        assert.ok(!ext.isActive);
        await assert.rejects(
            async () => ext.activate(),
            /smithy-language-server 0\.99\.0 has no GitHub release \(404 Not Found\)/
        );
        await waitFor('the retry to fail', () => showErrorMessage.mock.callCount() === 2, RESTART_TIMEOUT_MS);

        const error =
            "Couldn't download Smithy Language Server 0.99.0: smithy-language-server 0.99.0 has no GitHub release (404 Not Found)";
        assert.deepEqual(
            showErrorMessage.mock.calls.map((call) => call.arguments),
            [
                [error, 'Retry', 'Show Output'],
                [error, 'Retry', 'Show Output'],
            ]
        );
        assert.equal(requested.mock.callCount(), 2);
        await waitFor(
            'the download error in the Smithy log',
            () => readSmithyLog().includes(`${checksumsUrl} responded with 404: Not Found`),
            RESTART_TIMEOUT_MS
        );
    });

    test('Should show the Smithy output channel when Show Output is clicked after a failed download', async (t) => {
        assert.ok(smithyChannel);

        // Restored automatically when the test finishes.
        const show = t.mock.method(smithyChannel, 'show');
        t.mock.method(vscode.window, 'showErrorMessage', async () => 'Show Output');

        await vscode.workspace
            .getConfiguration('smithy')
            .update('server.version', '0.99.1', vscode.ConfigurationTarget.Global);
        await waitFor('the Smithy output channel to be shown', () => show.mock.callCount() === 1, RESTART_TIMEOUT_MS);
    });
});
