import { suite, test } from 'node:test';
import * as assert from 'assert';
import { vscode } from '../helper.ts';

suite('server-executable-missing', function () {
    test("Should fail activation when smithy.server.executable doesn't exist", async () => {
        const ext = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        assert.ok(ext);
        await assert.rejects(
            async () => ext.activate(),
            /Launching server using command .*server-executable-missing failed/
        );
    });
});
