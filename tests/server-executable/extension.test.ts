import { suite, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import * as assert from 'assert';
import { getDocUri, waitForPublishedDiagnostics, vscode } from '../helper.ts';

suite('server-executable', function () {
    const mainUri = getDocUri(import.meta.dirname, 'main.smithy');
    const isPublished = () => vscode.languages.getDiagnostics().some(([uri]) => uri.toString() === mainUri.toString());

    test('Should run smithy.server.executable, ignoring smithy.server.version and smithy.server.javaHome', async () => {
        const executable = vscode.workspace.getConfiguration('smithy').get<string>('server.executable');
        assert.ok(executable, 'runTest.ts should set smithy.server.executable for this suite');
        assert.equal(vscode.workspace.getConfiguration('smithy').get('server.version'), '0.1');
        assert.ok(vscode.workspace.getConfiguration('smithy').get('server.javaHome'));
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(mainUri));
        await waitForPublishedDiagnostics(mainUri);
        assert.deepStrictEqual(vscode.languages.getDiagnostics(mainUri), []);
    });

    test('Should keep the server running when smithy.server.version changes', async () => {
        assert.ok(isPublished());
        // The client clears its diagnostics when the server stops.
        let stopped = false;
        const listener = vscode.languages.onDidChangeDiagnostics(() => (stopped ||= !isPublished()));
        try {
            await vscode.workspace
                .getConfiguration('smithy')
                .update('server.version', '0.9.0', vscode.ConfigurationTarget.Global);
            await setTimeout(3000);
            assert.ok(!stopped, 'the language server stopped');
            assert.ok(isPublished());
        } finally {
            listener.dispose();
            await vscode.workspace
                .getConfiguration('smithy')
                .update('server.version', undefined, vscode.ConfigurationTarget.Global);
        }
    });
});
