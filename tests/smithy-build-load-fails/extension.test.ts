import * as assert from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { suite, test } from 'node:test';

import type { Location, LocationLink } from 'vscode';

import { getDocUri, waitFor, waitForPublishedDiagnostics, waitForWorkspaceWatcher, vscode } from '../helper.ts';

suite('smithy-build-load-fails', function () {
    // smithy-build.json lists a .jar source that isn't a zip archive, so loading the project throws.
    test('Should load the project when smithy-build.json is fixed on disk', async (t) => {
        if (process.platform === 'win32') {
            // The server doesn't move files opened before the project loaded into it on Windows.
            t.skip('https://github.com/smithy-lang/smithy-language-server/issues/373');
            return;
        }

        const mainUri = getDocUri(import.meta.dirname, 'model/main.smithy');
        const doc = await vscode.workspace.openTextDocument(mainUri);
        await vscode.window.showTextDocument(doc);
        await waitForPublishedDiagnostics(mainUri);

        const definition = async () => {
            const locations = await vscode.commands.executeCommand<(Location | LocationLink)[]>(
                'vscode.executeDefinitionProvider',
                mainUri,
                doc.positionAt(doc.getText().indexOf(': CityId') + ': '.length)
            );
            return locations.map((location) => ('uri' in location ? location.uri : location.targetUri).toString());
        };
        assert.deepEqual(await definition(), []);

        const buildPath = getDocUri(import.meta.dirname, 'smithy-build.json').fsPath;
        const original = readFileSync(buildPath, 'utf-8');
        t.after(() => writeFileSync(buildPath, original));

        await waitForWorkspaceWatcher(t, getDocUri(import.meta.dirname, '.'));
        writeFileSync(buildPath, original.replace(', "not-a-jar.jar"', ''));

        const expected = getDocUri(import.meta.dirname, 'model/types.smithy');
        await waitFor(
            `the definition of CityId to resolve to ${expected.fsPath}`,
            async () => {
                assert.deepEqual(await definition(), [expected.toString()]);
                return true;
            },
            30_000
        );
    });
});
