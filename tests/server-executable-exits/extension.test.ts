import { suite, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import * as assert from 'assert';
import { readFileSync } from 'fs';
import { vscode } from '../helper.ts';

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
});
