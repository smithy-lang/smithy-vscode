import * as assert from 'node:assert';
import { suite, test } from 'node:test';

import { getDocUri, vscode } from '../helper.ts';

suite('untrusted-workspace', function () {
    test('Should open smithy files without starting the server', async () => {
        assert.ok(!vscode.workspace.isTrusted);

        const extension = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        assert.ok(extension);
        assert.ok(extension.isActive);
        // The extension is already active, so this returns that activation's result and rejects if it failed.
        await extension.activate();

        const document = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        assert.equal(document.languageId, 'smithy');

        // The extension registers these when it starts the server.
        const commands = await vscode.commands.getCommands(true);
        for (const command of ['smithy.runSelector', 'smithy.clearSelector', 'smithy.toggleVersionPolicy']) {
            assert.ok(!commands.includes(command), `${command} is registered`);
        }
    });

    test('Should register the report issue command', async () => {
        // Not run here: this suite runs the installed extension, whose vscode.env the test can't mock.
        const commands = await vscode.commands.getCommands(true);
        assert.ok(commands.includes('smithy.reportIssue'));
    });
});
