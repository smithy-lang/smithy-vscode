import * as assert from 'node:assert';
import { suite, test } from 'node:test';

import { getDocUri, LATEST_RELEASE_TIMEOUT_MS, waitFor, vscode } from '../helper.ts';

suite('server-version-unsupported', function () {
    test("Run Selector shows an error when the language server isn't running", async (t) => {
        const ext = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        assert.ok(ext);
        await assert.rejects(async () => ext.activate(), /Unsupported smithy-language-server version: 0\.7\.0/);

        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        const setDecorations = t.mock.fn();
        t.mock.getter(vscode.window, 'activeTextEditor', () => ({ document: doc, setDecorations }));
        t.mock.method(vscode.window, 'showInputBox', async () => 'structure');
        const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);

        await vscode.commands.executeCommand('smithy.runSelector');

        assert.equal(setDecorations.mock.callCount(), 0);
        assert.equal(showErrorMessage.mock.callCount(), 1);
        assert.equal(showErrorMessage.mock.calls[0].arguments[0], "Smithy Language Server isn't running.");
    });

    test("Opening a smithyjar document fails when the language server isn't running", async () => {
        await assert.rejects(
            async () => vscode.workspace.openTextDocument(vscode.Uri.parse('smithyjar:/tmp/missing.jar!/model.smithy')),
            /Smithy Language Server isn't running\./
        );
    });

    test('Should start the server when Change Language Server Version switches to latest.release after activation failed', async (t) => {
        const ext = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        assert.ok(ext);
        await assert.rejects(async () => ext.activate(), /Unsupported smithy-language-server version: 0\.7\.0/);

        const mainUri = getDocUri(import.meta.dirname, 'main.smithy');
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(mainUri));
        // Pinned to 0.7.0, so this switches to latest.release without opening the picker.
        await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
        assert.equal(vscode.workspace.getConfiguration('smithy').get('server.version'), 'latest.release');
        await waitFor(
            'diagnostics to be published for main.smithy',
            () => vscode.languages.getDiagnostics().some(([uri]) => uri.toString() === mainUri.toString()),
            LATEST_RELEASE_TIMEOUT_MS
        );

        // Restored automatically when the test finishes.
        t.mock.method(vscode.window, 'showInputBox', async () => 'string');
        await vscode.commands.executeCommand('smithy.runSelector');
    });
});
