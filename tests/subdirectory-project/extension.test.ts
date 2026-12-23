import * as assert from 'node:assert';
import { suite, test } from 'node:test';

import { getDocUri, waitForPublishedDiagnostics, vscode } from '../helper.ts';

suite('subdirectory-project', function () {
    test('Should download jars even when not in workspace root', async () => {
        const smithyMainUri = getDocUri(import.meta.dirname, 'smithy/main.smithy');
        const doc = await vscode.workspace.openTextDocument(smithyMainUri);
        await vscode.window.showTextDocument(doc);
        await waitForPublishedDiagnostics(smithyMainUri);
        const diagnostics = vscode.languages.getDiagnostics(smithyMainUri);

        // We would have diagnostics for unknown traits if the jars weren't downloaded
        assert.equal(diagnostics.length, 0);
        return Promise.resolve();
    });
});
