import { suite, test } from 'node:test';
import * as assert from 'assert';
import { getDocUri, vscode } from '../helper.ts';

suite('selector-no-server', function () {
    test("Run shows an error when the language server isn't running", async (t) => {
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
});
