import * as assert from 'node:assert';
import { suite, test } from 'node:test';

import { getDocUri, waitFor, waitForServerStartup, vscode } from '../helper.ts';

suite('diagnostics-minimum-severity', function () {
    test('Should hide validation events below WARNING by default', async () => {
        const smithyMainUri = getDocUri(import.meta.dirname, 'main.smithy');
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(smithyMainUri));
        await waitForServerStartup();

        const diagnostics = await waitFor('diagnostics for the model', () => {
            const diagnostics = vscode.languages.getDiagnostics(smithyMainUri);
            return diagnostics.length > 0 && diagnostics;
        });

        // Each message starts with the event ID.
        const eventIds = diagnostics.map((diagnostic) => diagnostic.message.split(':')[0]).sort();
        assert.deepEqual(eventIds, ['DangerEvent', 'RangeTrait', 'WarningEvent']);
    });
});
