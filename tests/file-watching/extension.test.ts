import { before, suite, test } from 'node:test';
import * as assert from 'assert';
import { rmSync, writeFileSync } from 'fs';
import type { Location, LocationLink, TextDocument, Uri } from 'vscode';
import { getDocUri, waitFor, waitForPublishedDiagnostics, vscode } from '../helper.ts';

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
        if (process.platform === 'win32') {
            // The server's watcher patterns never match on Windows.
            t.skip('https://github.com/smithy-lang/smithy-language-server/issues/313');
            return;
        }

        const newUri = getDocUri(import.meta.dirname, 'model/new.smithy');
        t.after(() => rmSync(newUri.fsPath, { force: true }));

        // VS Code's workspace watcher, which reports the events the client watches for, starts some
        // time after the window opens, and can cover subdirectories later than the folder root. Events
        // before then are lost, so wait until it reports a probe file in the source directory.
        const probeUri = getDocUri(import.meta.dirname, 'model/watcher-probe.txt');
        const watcher = vscode.workspace.createFileSystemWatcher('**/watcher-probe.txt', false, false, true);

        let watching = false;
        watcher.onDidCreate(() => (watching = true));
        watcher.onDidChange(() => (watching = true));
        t.after(() => {
            watcher.dispose();
            rmSync(probeUri.fsPath, { force: true });
        });

        await waitFor(
            'the workspace watcher to report a file change',
            () => {
                writeFileSync(probeUri.fsPath, String(Date.now()));
                return watching;
            },
            30_000
        );

        writeFileSync(newUri.fsPath, '$version: "2.0"\n\nnamespace example.weather\n\nfloat ChanceOfRain\n');
        await waitForDefinition('ChanceOfRain', newUri);
    });

    test('Should reload the project when a source is added to smithy-build.json', async (t) => {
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
        await waitForDefinition('CityId', getDocUri(import.meta.dirname, 'extra/types.smithy'));
    });
});
