import * as assert from 'node:assert';
import { suite, test } from 'node:test';

import { vscode, waitFor } from '../helper.ts';

suite('activation-none', function () {
    test('Should start only once a smithy document is opened', async () => {
        const extension = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        assert.ok(extension);
        assert.ok(!extension.isActive);

        await vscode.workspace.openTextDocument({ language: 'smithy', content: '$version: "2.0"\n' });
        await waitFor('the extension to activate', () => extension.isActive);

        // The extension is already active, so this returns that activation's result and rejects if it failed.
        await extension.activate();
    });
});
