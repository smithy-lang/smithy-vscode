import * as assert from 'node:assert';
import type { ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { after, before, suite, test } from 'node:test';

import {
    getDocUri,
    readSmithyLog,
    vscode,
    waitFor,
    waitForPublishedDiagnostics,
    waitForServerStartup,
} from '../helper.ts';

// Required, since the properties of an imported module namespace can't be replaced.
const childProcess: typeof import('node:child_process') = createRequire(import.meta.url)('node:child_process');

// The timeout fails the suite if a request never settles, instead of hanging the run.
suite('server-executable-exits-mid-request', { timeout: 30_000 }, function () {
    // The server process the client started last. The client starts the first one before the tests
    // run, so this is set once the server restarts.
    let serverProcess: ChildProcess | undefined;
    const spawn = childProcess.spawn;

    before(() => {
        childProcess.spawn = ((...args: Parameters<typeof spawn>) => (serverProcess = spawn(...args))) as typeof spawn;
    });

    after(() => {
        childProcess.spawn = spawn;
    });

    test('Run Selector shows an error when the language server exits before it responds', async (t) => {
        await waitForServerStartup();

        // The client queues didOpen for a document that isn't visible when the server registers
        // document sync, until it next sends the server a message. Showing the document would make
        // the client send other requests, so open it after the registration instead.
        await waitFor(
            'the server to register didOpen for Smithy files',
            () => readSmithyLog().includes('"id": "SyncSmithyFiles/Open"'),
            10_000
        );

        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        // The server has then finished registering its capabilities, so the client isn't writing to
        // it when it exits.
        await waitForPublishedDiagnostics(doc.uri);

        const setDecorations = t.mock.fn();
        t.mock.getter(vscode.window, 'activeTextEditor', () => ({ document: doc, setDecorations }));
        t.mock.method(vscode.window, 'showInputBox', async () => '*');
        const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);

        await vscode.commands.executeCommand('smithy.runSelector');
        assert.equal(setDecorations.mock.callCount(), 0);
        assert.equal(showErrorMessage.mock.callCount(), 1);
        assert.equal(
            showErrorMessage.mock.calls[0].arguments[0],
            'Smithy Language Server stopped before it responded. Try again.'
        );
    });

    test('Run Selector shows an error when a write to the language server fails', async (t) => {
        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        const setDecorations = t.mock.fn();
        t.mock.getter(vscode.window, 'activeTextEditor', () => ({ document: doc, setDecorations }));
        // The proxy doesn't respond to this request, and keeps the server running.
        t.mock.method(vscode.window, 'showInputBox', async () => '[id = example.weather#NoResponse]');
        const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);

        // The client logs "Sending request" before it writes the request, so wait for the proxy instead.
        const selectorRequests = () => readSmithyLog().split('Test proxy received a NoResponse request').length - 1;
        const received = selectorRequests();
        const command = vscode.commands.executeCommand('smithy.runSelector');
        await waitFor('the proxy to receive the selector request', () => selectorRequests() > received, 10_000);

        // What Node.js does when a write to a server that exited fails, before the client sees the
        // server's output close.
        serverProcess!.stdin!.destroy(new Error('write EPIPE'));

        await command;
        assert.equal(setDecorations.mock.callCount(), 0);
        assert.equal(showErrorMessage.mock.callCount(), 1);
        assert.equal(
            showErrorMessage.mock.calls[0].arguments[0],
            'Smithy Language Server stopped before it responded. Try again.'
        );
    });

    test('Opening a smithyjar document fails when the language server exits before it responds', async () => {
        await assert.rejects(
            async () => vscode.workspace.openTextDocument(vscode.Uri.parse('smithyjar:/tmp/missing.jar!/model.smithy')),
            /Smithy Language Server stopped before it responded\. Try again\./
        );
    });
});
