import * as vscode from 'vscode';
import * as lsp from 'vscode-languageclient/node';

const SelectorCommandRequest = {
    type: new lsp.RequestType<{ expression: string }, lsp.Location[], void>('smithy/selectorCommand'),
};

export default class SelectorHandler {
    // Returns the current client, which changes when the language server restarts, or undefined while
    // no language server is running.
    private getClient: () => lsp.LanguageClient | undefined;
    private expression: string = '';
    private decorationType: vscode.TextEditorDecorationType;

    constructor(getClient: () => lsp.LanguageClient | undefined) {
        this.getClient = getClient;
        this.decorationType = createDecorationType();
    }

    async run() {
        const expression = await vscode.window.showInputBox({
            title: 'Run a selector',
            placeHolder: 'Enter selector expression',
            value: this.expression,
        });

        // Don't do anything if expression was not populated.
        if (!expression) {
            return;
        }

        // Don't do anything if there's no active editor.
        const activeEditor = vscode.window.activeTextEditor;
        if (!activeEditor) {
            return;
        }

        await this.clear();
        this.expression = expression;

        const client = this.getClient();
        if (!client) {
            vscode.window.showErrorMessage("Smithy Language Server isn't running.");
            return;
        }

        let response: lsp.Location[];
        try {
            response = await client.sendRequest(SelectorCommandRequest.type, { expression });
        } catch (err) {
            // The client rejects pending requests when the language server exits.
            if (err instanceof lsp.ResponseError && err.code === lsp.ErrorCodes.PendingResponseRejected) {
                vscode.window.showErrorMessage('Smithy Language Server stopped before it responded. Try again.');
                return;
            }

            // smithy-language-server 0.11.0 and later reject an invalid expression. Earlier versions return no
            // locations.
            vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
            return;
        }

        const ranges: vscode.Range[] = [];
        for (const location of response) {
            if (vscode.Uri.parse(location.uri).toString() === activeEditor.document.uri.toString()) {
                const range = new vscode.Range(
                    location.range.start.line,
                    location.range.start.character,
                    location.range.end.line,
                    location.range.end.character
                );
                ranges.push(range);
            }
        }

        activeEditor.setDecorations(this.decorationType, ranges);
    }

    async clear() {
        this.decorationType.dispose();
        this.decorationType = createDecorationType();
    }
}

function createDecorationType(): vscode.TextEditorDecorationType {
    return vscode.window.createTextEditorDecorationType({
        border: 'dotted',
        borderColor: '#C44536',
    });
}
