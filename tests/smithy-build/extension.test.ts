import * as assert from 'node:assert';
import { suite, test } from 'node:test';

import type { Location, LocationLink } from 'vscode';

import { getDocUri, waitFor, waitForPublishedDiagnostics, vscode } from '../helper.ts';

suite('smithy-build', function () {
    test('Should reload the project when a source is added to smithy-build.json', async (t) => {
        const mainUri = getDocUri(import.meta.dirname, 'model/main.smithy');
        const doc = await vscode.workspace.openTextDocument(mainUri);
        await vscode.window.showTextDocument(doc);
        await waitForPublishedDiagnostics(mainUri);

        const buildFile = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'smithy-build.json'));
        const original = buildFile.getText();

        t.after(async () => {
            const edit = new vscode.WorkspaceEdit();
            edit.replace(buildFile.uri, new vscode.Range(0, 0, buildFile.lineCount, 0), original);
            await vscode.workspace.applyEdit(edit);
            await buildFile.save();
        });

        const edit = new vscode.WorkspaceEdit();
        edit.replace(
            buildFile.uri,
            new vscode.Range(0, 0, buildFile.lineCount, 0),
            original.replace('["model"]', '["model", "extra"]')
        );

        assert.ok(await vscode.workspace.applyEdit(edit));
        assert.ok(await buildFile.save());

        const expected = getDocUri(import.meta.dirname, 'extra/types.smithy');
        await waitFor(
            `the definition of CityId to resolve to ${expected.fsPath}`,
            async () => {
                const locations = await vscode.commands.executeCommand<(Location | LocationLink)[]>(
                    'vscode.executeDefinitionProvider',
                    mainUri,
                    doc.positionAt(doc.getText().indexOf(': CityId') + ': '.length)
                );
                assert.equal(locations.length, 1);
                const uri = 'uri' in locations[0] ? locations[0].uri : locations[0].targetUri;
                assert.equal(uri.toString(), expected.toString());
                return true;
            },
            30_000
        );
    });
});
