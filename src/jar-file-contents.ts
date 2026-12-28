import * as vscode from 'vscode';
import * as lsp from 'vscode-languageclient/node';

const JarFileContentsRequest = {
    type: new lsp.RequestType<lsp.TextDocumentIdentifier, string, void>('smithy/jarFileContents'),
};

export default class JarFileContentsProvider implements vscode.TextDocumentContentProvider {
    // Returns the current client, which changes when the language server restarts, or undefined while
    // no language server is running.
    private getClient: () => lsp.LanguageClient | undefined;

    constructor(getClient: () => lsp.LanguageClient | undefined) {
        this.getClient = getClient;
    }

    provideTextDocumentContent(uri: vscode.Uri, token: vscode.CancellationToken): vscode.ProviderResult<string> {
        const client = this.getClient();
        if (!client) {
            throw new Error("Smithy Language Server isn't running.");
        }

        return client.sendRequest(JarFileContentsRequest.type, { uri: uri.toString() }, token).catch((err: unknown) => {
            // The client rejects pending requests when the language server exits.
            if (err instanceof lsp.ResponseError && err.code === lsp.ErrorCodes.PendingResponseRejected) {
                throw new Error('Smithy Language Server stopped before it responded. Try again.');
            }

            throw err;
        });
    }
}
