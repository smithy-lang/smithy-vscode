import * as assert from 'node:assert';
import { suite, test } from 'node:test';

import { vscode } from '../helper.ts';

suite('activation-smithy-project', function () {
    test('Should start without opening a smithy file', async () => {
        const extension = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        assert.ok(extension);
        assert.ok(extension.isActive);

        // The extension is already active, so this returns that activation's result and rejects if it failed.
        await extension.activate();
    });
});
