import { suite, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import * as assert from 'assert';
import { readFileSync } from 'fs';
import { getDocUri, vscode } from '../helper.ts';

suite('server-executable-exits', function () {
    test('Should not restart the server when it exits while starting', async () => {
        const ext = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        assert.ok(ext);
        // Rejects with a write error such as EPIPE if the server exits before the client sends initialize.
        await assert.rejects(async () => ext.activate());

        // Give a restart time to run the script again.
        await setTimeout(3000);
        const starts = readFileSync(process.env.SERVER_STARTS_FILE!, 'utf-8').split('\n').filter(Boolean);
        assert.equal(starts.length, 1);
    });

    test("Run Selector shows an error when the language server isn't running", async (t) => {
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
});
