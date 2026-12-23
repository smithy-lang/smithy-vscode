import * as assert from 'node:assert';
import { suite, test } from 'node:test';

import type { Location, LocationLink } from 'vscode';

import { getDocUri, waitForPublishedDiagnostics, vscode } from '../helper.ts';

suite('smithy-project', function () {
    test('Should load the project from .smithy-project.json sources', async () => {
        const mainUri = getDocUri(import.meta.dirname, 'model/main.smithy');
        const doc = await vscode.workspace.openTextDocument(mainUri);
        await vscode.window.showTextDocument(doc);
        await waitForPublishedDiagnostics(mainUri);

        // CityId is defined in types.smithy, which the server only sees if it loaded both files
        // from the project's sources.
        const locations = await vscode.commands.executeCommand<(Location | LocationLink)[]>(
            'vscode.executeDefinitionProvider',
            mainUri,
            doc.positionAt(doc.getText().indexOf('id: CityId') + 'id: '.length)
        );
        assert.equal(locations.length, 1);
        const uri = 'uri' in locations[0] ? locations[0].uri : locations[0].targetUri;
        assert.equal(uri.toString(), getDocUri(import.meta.dirname, 'model/types.smithy').toString());
    });
});
