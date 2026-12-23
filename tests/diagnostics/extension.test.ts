import * as assert from 'node:assert';
import { suite, test } from 'node:test';

import { getDocUri, waitFor, waitForServerStartup, vscode } from '../helper.ts';

suite('diagnostics', function () {
    test('Should provide diagnostics', async () => {
        const smithyMainUri = getDocUri(import.meta.dirname, 'main.smithy');
        const doc = await vscode.workspace.openTextDocument(smithyMainUri);
        await vscode.window.showTextDocument(doc);
        await waitForServerStartup();
        const diagnostics = await waitFor('diagnostics for the broken model', () => {
            const diagnostics = vscode.languages.getDiagnostics(smithyMainUri);
            return diagnostics.length > 0 && diagnostics;
        });

        assert.match(diagnostics[0].message, /Cannot apply `smithy.api#deprecated` to an immutable prelude shape/);
        assert.equal(diagnostics[0].range.start.line, 4);
        assert.equal(diagnostics[0].range.start.character, 24);
        return Promise.resolve();
    });

    test('Should update diagnostics after an edit', async () => {
        const smithyMainUri = getDocUri(import.meta.dirname, 'main.smithy');
        const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(smithyMainUri));
        await waitForServerStartup();
        const hasBrokenModelDiagnostic = () =>
            vscode.languages
                .getDiagnostics(smithyMainUri)
                .some((diagnostic) => /Cannot apply `smithy.api#deprecated`/.test(diagnostic.message));
        await waitFor('diagnostics for the broken model', hasBrokenModelDiagnostic);
        // Comment out the broken line, then uncomment it.
        const lineStart = new vscode.Position(4, 0);
        try {
            assert.ok(await editor.edit((builder) => builder.insert(lineStart, '// ')));
            await waitFor(
                'diagnostics to clear after the fix',
                () => {
                    // Throw, rather than return false, so a timeout reports the remaining diagnostics.
                    assert.deepEqual(vscode.languages.getDiagnostics(smithyMainUri), []);
                    return true;
                },
                30_000
            );
            assert.ok(
                await editor.edit((builder) => builder.delete(new vscode.Range(lineStart, new vscode.Position(4, 3))))
            );
            await waitFor('diagnostics for the broken model to come back', hasBrokenModelDiagnostic, 30_000);
        } finally {
            // Discard the edits, so the fixture stays unchanged.
            await vscode.window.showTextDocument(editor.document);
            await vscode.commands.executeCommand('workbench.action.files.revert');
        }
    });
});
