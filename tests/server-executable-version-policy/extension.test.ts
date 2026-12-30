import * as assert from 'node:assert';
import { after, before, mock, suite, test, type Mock } from 'node:test';

import { vscode, waitFor } from '../helper.ts';

suite('server-executable-version-policy', function () {
    const IGNORED_MESSAGE = 'smithy.server.version is ignored while smithy.server.executable is set.';

    // Every information message the extension has shown since before it activated.
    let showInformationMessage: Mock<typeof vscode.window.showInformationMessage>;

    const userVersion = () => vscode.workspace.getConfiguration('smithy').inspect('server.version')?.globalValue;

    // Runs Smithy: Change Language Server Version, which the language status item's Change Version link
    // also runs. Returns whether it showed IGNORED_MESSAGE, and how many times it opened the version picker.
    const changeVersion = async () => {
        const since = showInformationMessage.mock.callCount();
        const showQuickPick = mock.method(vscode.window, 'showQuickPick', async (items: readonly string[]) => items[0]);

        try {
            await vscode.commands.executeCommand('smithy.toggleVersionPolicy');
        } finally {
            showQuickPick.mock.restore();
        }

        return {
            ignoredMessageShown: showInformationMessage.mock.calls
                .slice(since)
                .some((call) => call.arguments[0] === IGNORED_MESSAGE),
            pickerOpened: showQuickPick.mock.callCount(),
        };
    };

    before(async () => {
        showInformationMessage = mock.method(vscode.window, 'showInformationMessage', async () => undefined);

        const extension = vscode.extensions.getExtension('smithy.smithy-vscode-extension');
        assert.ok(extension);
        assert.ok(!extension.isActive);
        await vscode.workspace.openTextDocument({ language: 'smithy', content: '$version: "2.0"\n' });
        await waitFor('the extension to activate', () => extension.isActive);
        // The extension is already active, so this returns that activation's result and rejects if it failed.
        await extension.activate();
    });

    after(() => mock.restoreAll());

    test('Should not ask whether to use the latest language server or pin a version', () => {
        const buttons = showInformationMessage.mock.calls.flatMap((call) => call.arguments.slice(1));

        assert.ok(!buttons.includes('Pin a version'));
    });

    test('Should keep smithy.server.version unset when Change Language Server Version runs', async () => {
        assert.equal(userVersion(), undefined);

        const { ignoredMessageShown, pickerOpened } = await changeVersion();

        assert.equal(userVersion(), undefined);
        assert.equal(pickerOpened, 0);
        assert.ok(ignoredMessageShown);
    });

    test('Should keep smithy.server.version pinned when Change Language Server Version runs', async () => {
        await vscode.workspace
            .getConfiguration('smithy')
            .update('server.version', '0.11.0', vscode.ConfigurationTarget.Global);

        const { ignoredMessageShown } = await changeVersion();

        assert.equal(userVersion(), '0.11.0');
        assert.ok(ignoredMessageShown);
    });
});
