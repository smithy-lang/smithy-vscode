import * as assert from 'node:assert';
import { suite, test, type Mock, type TestContext } from 'node:test';

import type { DecorationRenderOptions, Range, TextDocument, TextEditor, TextEditorDecorationType } from 'vscode';

import { getDocUri, waitForServerStartup, vscode } from '../helper.ts';

// Start lines of `ranges`, in order.
function startLines(ranges: readonly Range[]): number[] {
    return ranges.map((range) => range.start.line).sort((a, b) => a - b);
}

// Runs the `operation` selector with an active editor on `document`, and returns the lines it decorated, in order.
async function runSelector(t: TestContext, document: Pick<TextDocument, 'uri' | 'fileName'>): Promise<number[]> {
    await waitForServerStartup();
    let decorated: readonly Range[] | undefined;
    const editor = {
        document,
        setDecorations: (_type: TextEditorDecorationType, ranges: readonly Range[]) => {
            decorated = ranges;
        },
    };
    // Restored automatically when the test finishes.
    t.mock.method(vscode.window, 'showInputBox', async () => 'operation');
    t.mock.getter(vscode.window, 'activeTextEditor', () => editor);
    await vscode.commands.executeCommand('smithy.runSelector');
    assert.ok(decorated, 'setDecorations was not called');
    return startLines(decorated);
}

// Lines of the operations in `document`, which the `operation` selector decorates.
function operationLines(document: TextDocument): number[] {
    return shapeLines(document, 'operation');
}

// Lines of the shapes of `type` in `document`, which the `type` selector decorates.
function shapeLines(document: TextDocument, type: string): number[] {
    return document
        .getText()
        .split('\n')
        .flatMap((line, i) => (line.startsWith(`${type} `) ? [i] : []));
}

type TrackedDecorationType = { key: string; dispose: Mock<() => void> };

// Records the decoration types the selector creates and what it decorates in `editor`, which stays
// the active editor. The editor and decoration types the API returns are frozen, so their methods
// can't be mocked. Wrap them instead: decoration types to spy on dispose(), which removes their
// decorations, and the editor to record what's decorated before passing it to the real editor.
function trackDecorations(t: TestContext, editor: TextEditor) {
    const tracked: {
        created: TrackedDecorationType[];
        decorated?: { type: TextEditorDecorationType; ranges: readonly Range[] };
    } = { created: [] };

    const createType = vscode.window.createTextEditorDecorationType;
    t.mock.method(vscode.window, 'createTextEditorDecorationType', (options: DecorationRenderOptions) => {
        const real = createType(options);
        const type = { key: real.key, dispose: t.mock.fn(() => real.dispose()) };
        tracked.created.push(type);
        return type;
    });

    t.mock.getter(vscode.window, 'activeTextEditor', () => ({
        document: editor.document,
        setDecorations: (type: TextEditorDecorationType, ranges: readonly Range[]) => {
            tracked.decorated = { type, ranges };
            editor.setDecorations(type, ranges);
        },
    }));

    return tracked;
}

suite('selector', function () {
    // First, since the input is prefilled with the last expression that ran.
    test('Starts with an empty input that shows a placeholder', async (t) => {
        await waitForServerStartup();

        const showInputBox = t.mock.method(vscode.window, 'showInputBox', async () => undefined);

        await vscode.commands.executeCommand('smithy.runSelector');

        const options = showInputBox.mock.calls[0].arguments[0];
        assert.ok(!options?.value, `The input was prefilled with ${options?.value}`);
        assert.equal(options?.placeHolder, 'Enter selector expression');
    });

    test('Decorates the selected shapes in the active file', async (t) => {
        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        assert.deepEqual(await runSelector(t, doc), operationLines(doc));
    });

    test('Decorates the selected shapes when the file path has a space', async (t) => {
        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'weather alerts.smithy'));
        assert.deepEqual(await runSelector(t, doc), operationLines(doc));
    });

    test('Decorates the selected shapes when the file path has backslashes, as on Windows', async (t) => {
        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        const fileName = doc.fileName.replaceAll('/', '\\');
        assert.deepEqual(await runSelector(t, { uri: doc.uri, fileName }), operationLines(doc));
    });

    test("Doesn't decorate shapes in a file whose path ends with the active file's path", async (t) => {
        const uri = vscode.Uri.file('/selector/workspace/main.smithy');
        assert.deepEqual(await runSelector(t, { uri, fileName: uri.fsPath }), []);
    });

    test('Decorates the names of the selected shapes', async (t) => {
        await waitForServerStartup();

        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        const setDecorations = t.mock.fn();

        t.mock.getter(vscode.window, 'activeTextEditor', () => ({ document: doc, setDecorations }));
        t.mock.method(vscode.window, 'showInputBox', async () => 'operation');
        await vscode.commands.executeCommand('smithy.runSelector');

        assert.equal(setDecorations.mock.callCount(), 1);
        const ranges: Range[] = setDecorations.mock.calls[0].arguments[1];
        assert.deepEqual(
            ranges.map((range) => doc.getText(range)).sort(),
            Array.from(doc.getText().matchAll(/^operation (\w+)/gm), (match) => match[1]).sort()
        );
    });

    test('Shows an error for an invalid selector', async (t) => {
        await waitForServerStartup();

        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        const setDecorations = t.mock.fn();
        const showErrorMessage = t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);

        t.mock.getter(vscode.window, 'activeTextEditor', () => ({ document: doc, setDecorations }));
        t.mock.method(vscode.window, 'showInputBox', async () => 'operation[');
        await vscode.commands.executeCommand('smithy.runSelector');

        assert.equal(setDecorations.mock.callCount(), 0);
        assert.equal(showErrorMessage.mock.callCount(), 1);
        assert.match(String(showErrorMessage.mock.calls[0].arguments[0]), /^Invalid selector: /);
    });

    test('Clear removes the decorations that Run added', async (t) => {
        await waitForServerStartup();

        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        const tracked = trackDecorations(t, await vscode.window.showTextDocument(doc));
        t.mock.method(vscode.window, 'showInputBox', async () => 'operation');

        await vscode.commands.executeCommand('smithy.runSelector');
        const [type] = tracked.created;
        assert.ok(tracked.decorated, 'setDecorations was not called');
        assert.equal(tracked.decorated.type, type);
        assert.deepEqual(startLines(tracked.decorated.ranges), operationLines(doc));
        assert.equal(type.dispose.mock.callCount(), 0);

        await vscode.commands.executeCommand('smithy.clearSelector');
        assert.equal(type.dispose.mock.callCount(), 1);
    });

    test("A second run replaces the first run's decorations", async (t) => {
        await waitForServerStartup();

        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        const tracked = trackDecorations(t, await vscode.window.showTextDocument(doc));
        const inputs = ['operation', 'resource'];
        t.mock.method(vscode.window, 'showInputBox', async () => inputs.shift());

        await vscode.commands.executeCommand('smithy.runSelector');
        await vscode.commands.executeCommand('smithy.runSelector');
        const [first, second] = tracked.created;
        assert.equal(first.dispose.mock.callCount(), 1);
        assert.equal(second.dispose.mock.callCount(), 0);
        assert.ok(tracked.decorated, 'setDecorations was not called');
        assert.equal(tracked.decorated.type, second);
        assert.deepEqual(startLines(tracked.decorated.ranges), shapeLines(doc, 'resource'));
    });

    test('A run that selects nothing removes the previous decorations', async (t) => {
        await waitForServerStartup();

        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        const tracked = trackDecorations(t, await vscode.window.showTextDocument(doc));
        const inputs = ['operation', '[id=example.weather#Missing]'];
        t.mock.method(vscode.window, 'showInputBox', async () => inputs.shift());

        await vscode.commands.executeCommand('smithy.runSelector');
        await vscode.commands.executeCommand('smithy.runSelector');
        const [first, second] = tracked.created;
        assert.equal(first.dispose.mock.callCount(), 1);
        assert.deepEqual(tracked.decorated, { type: second, ranges: [] });
    });

    test('Prefills the input with the last expression that ran', async (t) => {
        await waitForServerStartup();

        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        await vscode.window.showTextDocument(doc);
        const inputs = ['resource', 'operation'];
        const showInputBox = t.mock.method(vscode.window, 'showInputBox', async () => inputs.shift());

        await vscode.commands.executeCommand('smithy.runSelector');
        await vscode.commands.executeCommand('smithy.runSelector');

        assert.equal(showInputBox.mock.calls[1].arguments[0]?.value, 'resource');
    });

    test('Prefills the input with an invalid expression, so it can be fixed', async (t) => {
        await waitForServerStartup();

        const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
        await vscode.window.showTextDocument(doc);
        const inputs = ['operation[', 'operation'];
        const showInputBox = t.mock.method(vscode.window, 'showInputBox', async () => inputs.shift());
        t.mock.method(vscode.window, 'showErrorMessage', async () => undefined);

        await vscode.commands.executeCommand('smithy.runSelector');
        await vscode.commands.executeCommand('smithy.runSelector');

        assert.equal(showInputBox.mock.calls[1].arguments[0]?.value, 'operation[');
    });

    for (const [name, input] of [
        ['empty', ''],
        ['cancelled', undefined],
    ] as const) {
        test(`Does nothing when the selector input is ${name}`, async (t) => {
            await waitForServerStartup();

            const doc = await vscode.workspace.openTextDocument(getDocUri(import.meta.dirname, 'main.smithy'));
            const setDecorations = t.mock.fn();
            const createType = t.mock.method(vscode.window, 'createTextEditorDecorationType');

            t.mock.getter(vscode.window, 'activeTextEditor', () => ({ document: doc, setDecorations }));
            t.mock.method(vscode.window, 'showInputBox', async () => input);
            await vscode.commands.executeCommand('smithy.runSelector');

            assert.equal(setDecorations.mock.callCount(), 0);
            // clear() always creates a new type, so no call means nothing was cleared.
            assert.equal(createType.mock.callCount(), 0);
        });
    }

    test('Does nothing when there is no active editor', async (t) => {
        await waitForServerStartup();

        const createType = t.mock.method(vscode.window, 'createTextEditorDecorationType');
        t.mock.getter(vscode.window, 'activeTextEditor', () => undefined);
        t.mock.method(vscode.window, 'showInputBox', async () => 'operation');

        await vscode.commands.executeCommand('smithy.runSelector');
        assert.equal(createType.mock.callCount(), 0);
    });
});
