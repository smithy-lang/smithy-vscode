import * as assert from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { before, suite, test, type TestContext } from 'node:test';

import type { Location, LocationLink, TextDocument, Uri } from 'vscode';

import { getDocUri, waitFor, waitForPublishedDiagnostics, waitForWorkspaceWatcher, vscode } from '../helper.ts';

suite('smithy-build', function () {
    const mainUri = getDocUri(import.meta.dirname, 'model/main.smithy');
    const buildUri = getDocUri(import.meta.dirname, 'smithy-build.json');
    const expected = getDocUri(import.meta.dirname, 'extra/types.smithy');
    let doc: TextDocument;

    // Waits until go to definition on CityId in main.smithy resolves to `uri`, or to nothing if it's
    // undefined.
    async function waitForCityIdDefinition(uri: Uri | undefined): Promise<void> {
        await waitFor(
            `the definition of CityId to resolve to ${uri?.fsPath ?? 'nothing'}`,
            async () => {
                const locations = await vscode.commands.executeCommand<(Location | LocationLink)[]>(
                    'vscode.executeDefinitionProvider',
                    mainUri,
                    doc.positionAt(doc.getText().indexOf(': CityId') + ': '.length)
                );
                const uris = locations.map((location) =>
                    ('uri' in location ? location.uri : location.targetUri).toString()
                );
                assert.deepEqual(uris, uri ? [uri.toString()] : []);
                return true;
            },
            30_000
        );
    }

    // Writes `text` to smithy-build.json on disk, outside the editor.
    async function writeBuildFile(t: TestContext, text: string): Promise<void> {
        const original = readFileSync(buildUri.fsPath, 'utf-8');
        t.after(async () => {
            writeFileSync(buildUri.fsPath, original);
            await waitForCityIdDefinition(undefined);
        });

        await waitForWorkspaceWatcher(t, getDocUri(import.meta.dirname, '.'));
        writeFileSync(buildUri.fsPath, text);
    }

    before(async () => {
        doc = await vscode.workspace.openTextDocument(mainUri);
        await vscode.window.showTextDocument(doc);
        await waitForPublishedDiagnostics(mainUri);
    });

    // Runs before the tests that open smithy-build.json, so the server learns of the change only from
    // its file watcher.
    test('Should reload the project when smithy-build.json changes on disk', async (t) => {
        assert.ok(!vscode.workspace.textDocuments.some((document) => document.uri.toString() === buildUri.toString()));

        await writeBuildFile(t, readFileSync(buildUri.fsPath, 'utf-8').replace('["model"]', '["model", "extra"]'));
        await waitForCityIdDefinition(expected);
    });

    test('Should reload the project when a source is added to smithy-build.json', async (t) => {
        const buildFile = await vscode.workspace.openTextDocument(buildUri);
        const original = buildFile.getText();

        t.after(async () => {
            const edit = new vscode.WorkspaceEdit();
            edit.replace(buildFile.uri, new vscode.Range(0, 0, buildFile.lineCount, 0), original);
            await vscode.workspace.applyEdit(edit);
            await buildFile.save();
            await waitForCityIdDefinition(undefined);
        });

        const edit = new vscode.WorkspaceEdit();
        edit.replace(
            buildFile.uri,
            new vscode.Range(0, 0, buildFile.lineCount, 0),
            original.replace('["model"]', '["model", "extra"]')
        );

        assert.ok(await vscode.workspace.applyEdit(edit));
        assert.ok(await buildFile.save());

        await waitForCityIdDefinition(expected);
    });

    test('Should reload the project when smithy-build.json changes on disk while open without unsaved changes', async (t) => {
        const buildFile = await vscode.workspace.openTextDocument(buildUri);
        assert.ok(!buildFile.isDirty);

        await writeBuildFile(t, buildFile.getText().replace('["model"]', '["model", "extra"]'));
        await waitForCityIdDefinition(expected);
    });
});
