import { suite, test } from 'node:test';
import * as assert from 'assert';
import { getDocUri, waitFor, waitForServerStartup, vscode } from '../helper.ts';

suite('diagnostics-minimum-severity-note', function () {
    test('Should show validation events of every severity', async () => {
        assert.equal(
            vscode.workspace.getConfiguration('smithy').get('server.diagnostics.minimumSeverity'),
            'NOTE',
            'settings.ts should set smithy.server.diagnostics.minimumSeverity'
        );
        const smithyMainUri = getDocUri(import.meta.dirname, 'main.smithy');
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(smithyMainUri));
        await waitForServerStartup();

        const diagnostics = await waitFor('diagnostics for the model', () => {
            const diagnostics = vscode.languages.getDiagnostics(smithyMainUri);
            return diagnostics.length > 0 && diagnostics;
        });
        // Each message starts with the event ID.
        const eventIds = diagnostics.map((diagnostic) => diagnostic.message.split(':')[0]).sort();
        assert.deepEqual(eventIds, ['DangerEvent', 'NoteEvent', 'RangeTrait', 'WarningEvent']);
    });

    test('Should restart the server when changed', async () => {
        const smithyMainUri = getDocUri(import.meta.dirname, 'main.smithy');
        await vscode.workspace
            .getConfiguration('smithy')
            .update('server.diagnostics.minimumSeverity', 'WARNING', vscode.ConfigurationTarget.Global);

        // Shorter than the default timeout, since the language server is already installed.
        await waitFor(
            'diagnostics without NOTE events',
            () => {
                const eventIds = vscode.languages
                    .getDiagnostics(smithyMainUri)
                    .map((diagnostic) => diagnostic.message.split(':')[0])
                    .sort();
                return eventIds.join() === 'DangerEvent,RangeTrait,WarningEvent';
            },
            30_000
        );
    });
});
