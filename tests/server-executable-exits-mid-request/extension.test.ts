import * as assert from 'node:assert';
import { suite, test } from 'node:test';

import { getDocUri, vscode, waitForServerStartup } from '../helper.ts';

suite('server-executable-exits-mid-request', function () {
    test('Run Selector shows an error when the language server exits before it responds', async (t) => {
        await waitForServerStartup();
        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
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

    test('Opening a smithyjar document fails when the language server exits before it responds', async () => {
        await assert.rejects(
            async () => vscode.workspace.openTextDocument(vscode.Uri.parse('smithyjar:/tmp/missing.jar!/model.smithy')),
            /Smithy Language Server stopped before it responded\. Try again\./
        );
    });
});
