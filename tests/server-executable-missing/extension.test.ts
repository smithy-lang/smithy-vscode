import * as assert from 'node:assert';
import { suite, test } from 'node:test';

import { getDocUri, waitFor, vscode } from '../helper.ts';

suite('server-executable-missing', function () {
    test("Should fail activation when smithy.server.executable doesn't exist", async () => {
        const ext = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        assert.ok(ext);
        await assert.rejects(
            async () => ext.activate(),
            /smithy\.server\.executable is set to .*server-executable-missing, but it doesn't exist\./
        );
    });

    test('Should start the server when smithy.server.executable is removed after activation failed', async (t) => {
        const mainUri = getDocUri(import.meta.dirname, 'main.smithy');
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(mainUri));
        await vscode.workspace
            .getConfiguration('smithy')
            .update('server.executable', undefined, vscode.ConfigurationTarget.Global);
        await waitFor(
            'diagnostics to be published for main.smithy',
            () => vscode.languages.getDiagnostics().some(([uri]) => uri.toString() === mainUri.toString()),
            30_000
        );

        // Restored automatically when the test finishes.
        t.mock.method(vscode.window, 'showInputBox', async () => 'string');
        await vscode.commands.executeCommand('smithy.runSelector');
    });
});
