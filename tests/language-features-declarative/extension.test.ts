import * as assert from 'node:assert';
import { afterEach, before, suite, test } from 'node:test';

import type { TextEditor } from 'vscode';

import { getDocUri, vscode } from '../helper.ts';

// Tests the snippets and language configuration that package.json contributes, which work without
// the language server.
suite('language-features-declarative', function () {
    const mainUri = getDocUri(import.meta.dirname, 'main.smithy');
    let editor: TextEditor;

    // Empties main.smithy, runs `command` in it, and returns its text, with LF line endings.
    const runInEmptyDocument = async (command: string, args?: object) => {
        const document = editor.document;
        await editor.edit((builder) =>
            builder.delete(new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)))
        );
        await vscode.commands.executeCommand(command, args);
        return document.getText().replace(/\r\n/g, '\n');
    };

    before(async () => {
        editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(mainUri));
    });

    // Discard the test's edits, so the fixture stays unchanged.
    afterEach(async () => {
        await vscode.window.showTextDocument(editor.document);
        await vscode.commands.executeCommand('workbench.action.files.revert');
    });

    test('Should open .smithy files as Smithy', async () => {
        assert.equal(editor.document.languageId, 'smithy');
    });

    test('Should insert snippets', async () => {
        const text = await runInEmptyDocument('editor.action.insertSnippet', {
            langId: 'smithy',
            name: 'Add Structure shape',
        });
        assert.equal(text, 'structure MyStructure {\n}');
    });

    test('Should toggle line comments', async () => {
        editor.selection = new vscode.Selection(0, 0, 0, 0);
        await vscode.commands.executeCommand('editor.action.commentLine');
        assert.equal(editor.document.lineAt(0).text, '// $version: "2.0"');
    });

    for (const [open, close] of [
        ['{', '}'],
        ['[', ']'],
        ['(', ')'],
        ['"', '"'],
        ['"""', '"""'],
    ]) {
        test(`Should auto-close ${open}`, async () => {
            assert.equal(await runInEmptyDocument('type', { text: open }), open + close);
        });
    }
});
