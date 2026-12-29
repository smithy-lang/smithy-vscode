import * as assert from 'node:assert';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { suite, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';

import type { Uri } from 'vscode';

import { clearPidOnExit } from '../../src/server.ts';
import { getDocUri, waitForPublishedDiagnostics, waitForServerStartup, vscode } from '../helper.ts';

// Required like vscode in helper.ts, since the client requires vscode.
const lsp: typeof import('vscode-languageclient/node') = createRequire(import.meta.url)('vscode-languageclient/node');

suite('startup', function () {
    test('Should start extension and Language Server', async () => {
        const smithyMainUri = getDocUri(import.meta.dirname, 'main.smithy');
        const doc = await vscode.workspace.openTextDocument(smithyMainUri);
        const editor = await vscode.window.showTextDocument(doc);
        const ext = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        await waitForPublishedDiagnostics(smithyMainUri);
        const diagnostics = vscode.languages.getDiagnostics(smithyMainUri);

        // Grab model file directly
        const modelFile = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        const modelFileText = modelFile.getText();

        assert.match(modelFileText, /namespace example.weather/);

        assert.notEqual(doc, undefined);
        assert.notEqual(editor, undefined);
        assert.ok(ext);
        assert.equal(ext.isActive, true);
        assert.deepStrictEqual(diagnostics, []);
    });

    test('Should register language', async () => {
        const languages = await vscode.languages.getLanguages();
        assert.equal(languages.includes('smithy'), true);
    });

    test('Should not force kill a process that got the pid of a stopped server', async (t) => {
        // In the extension host, process.execPath is VS Code, which runs as Node with this variable.
        const options = { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } };
        const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], options);
        t.after(() => other.kill());
        await once(other, 'spawn');

        // A server that exits, after which the OS gives its pid to `other`.
        const server = spawn(process.execPath, ['-e', ''], options);
        Object.defineProperty(server, 'pid', { value: other.pid });
        clearPidOnExit(server);
        await once(server, 'exit');

        // The client calls this once it stops the server, and 2 seconds later force kills the
        // process tree of the server's pid if a process with that pid is running.
        const client = lsp.LanguageClient.prototype as unknown as { checkProcessDied(server: ChildProcess): void };
        client.checkProcessDied(server);
        await setTimeout(3000);
        assert.equal(other.exitCode, null);
        assert.equal(other.signalCode, null);
    });

    test('Should open the bug report form with the running versions filled in', async (t) => {
        await waitForServerStartup();
        const openExternal = t.mock.method(vscode.env, 'openExternal', async (_target: Uri) => true);

        await vscode.commands.executeCommand('smithy.reportIssue');

        assert.equal(openExternal.mock.callCount(), 1);
        const url = new URL(openExternal.mock.calls[0].arguments[0].toString(true));
        const extension = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        assert.equal(url.origin + url.pathname, 'https://github.com/smithy-lang/smithy-vscode/issues/new');
        assert.equal(url.searchParams.get('template'), 'bug_report.yml');
        assert.equal(url.searchParams.get('extension-version'), extension?.packageJSON.version);
        assert.match(url.searchParams.get('server-version') ?? '', /^\d+\.\d+\.\d+$/);
        assert.equal(url.searchParams.get('editor'), `${vscode.env.appName} ${vscode.version}`);
        assert.equal(url.searchParams.get('os'), `${process.platform} ${process.arch}`);
    });
});
