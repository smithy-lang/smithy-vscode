import * as assert from 'node:assert';
import { rmSync, writeFileSync } from 'node:fs';
import { before, suite, test } from 'node:test';

import type { Location, LocationLink, TextDocument, Uri } from 'vscode';

import { getDocUri, waitFor, waitForPublishedDiagnostics, waitForWorkspaceWatcher, vscode } from '../helper.ts';

suite('file-watching', function () {
    const mainUri = getDocUri(import.meta.dirname, 'model/main.smithy');
    let doc: TextDocument;

    // Waits until go to definition on `target` in main.smithy resolves to `expected`.
    async function waitForDefinition(target: string, expected: Uri): Promise<void> {
        await waitFor(
            `the definition of ${target} to resolve to ${expected.fsPath}`,
            async () => {
                const locations = await vscode.commands.executeCommand<(Location | LocationLink)[]>(
                    'vscode.executeDefinitionProvider',
                    mainUri,
                    doc.positionAt(doc.getText().indexOf(`: ${target}`) + ': '.length)
                );
                assert.equal(locations.length, 1);
                const uri = 'uri' in locations[0] ? locations[0].uri : locations[0].targetUri;
                assert.equal(uri.toString(), expected.toString());
                return true;
            },
            30_000
        );
    }

    before(async () => {
        doc = await vscode.workspace.openTextDocument(mainUri);
        await vscode.window.showTextDocument(doc);
        await waitForPublishedDiagnostics(mainUri);
    });

    test('Should load a Smithy file created in a source directory', async (t) => {
        const newUri = getDocUri(import.meta.dirname, 'model/new.smithy');
        t.after(() => rmSync(newUri.fsPath, { force: true }));

        await waitForWorkspaceWatcher(t, getDocUri(import.meta.dirname, 'model'));
        writeFileSync(newUri.fsPath, '$version: "2.0"\n\nnamespace example.weather\n\nfloat ChanceOfRain\n');
        await waitForDefinition('ChanceOfRain', newUri);
    });
});
