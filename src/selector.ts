import * as vscode from 'vscode';
import * as lsp from 'vscode-languageclient/node';

const SelectorCommandRequest = {
    type: new lsp.RequestType<{ expression: string }, lsp.Location[], void>('smithy/selectorCommand'),
};

export default class SelectorHandler {
    // Returns the current client, which changes when the language server restarts.
    private getClient: () => lsp.LanguageClient;
    private expression: string = 'Enter selector expression';
    private decorationType: vscode.TextEditorDecorationType;

    constructor(getClient: () => lsp.LanguageClient) {
        this.getClient = getClient;
        this.decorationType = createDecorationType();
    }

    async run() {
        const expression = await vscode.window.showInputBox({
            title: 'Run a selector',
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

        let response: lsp.Location[];
        try {
            response = await this.getClient().sendRequest(SelectorCommandRequest.type, { expression });
        } catch (err) {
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
