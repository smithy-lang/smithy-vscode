import { DOMParser } from '@xmldom/xmldom';
import { accessSync, constants, existsSync, statSync } from 'fs';
import { basename, delimiter, join, resolve } from 'path';
import * as vscode from 'vscode';
import * as lsp from 'vscode-languageclient/node';

import * as config from './config';
import JarFileContentsProvider from './jar-file-contents';
import SelectorHandler from './selector';
import downloadLanguageServerIfRequired, {
    compareVersions,
    isSupportedVersion,
    MINIMUM_VERSION,
} from './download-language-server';
import { logger } from './logger';

let client: lsp.LanguageClient | undefined;

// The running language server: its command, args, and initialization options, its version if the
// extension downloaded it, and the smithy.server.executable it was started from, if any. The args
// include the version and Java path.
let runningServer: { launch: string; version: string | undefined; executable: string | undefined } | undefined;

let versionStatusBarItem: vscode.StatusBarItem;

// Settles once the language server's current start or restart, if any, finishes.
let serverUpdates: Promise<unknown> = Promise.resolve();

const VERSION_POLICY_PROMPTED_KEY = 'smithy.versionPolicyPrompted';
const LATEST_RELEASE = 'latest.release';

export async function activate(context: vscode.ExtensionContext) {
    // The client doesn't dispose a channel passed in via options, so we own its lifecycle.
    context.subscriptions.push(logger);

    // The language server loads the project's dependencies, and Smithy runs trait and validator classes
    // from them, so starting it can run code from the workspace.
    if (!vscode.workspace.isTrusted) {
        logger.info("The workspace isn't trusted. smithy-language-server will start once you trust it.");
        context.subscriptions.push(
            vscode.workspace.onDidGrantWorkspaceTrust(() =>
                activateInTrustedWorkspace(context).catch((err) =>
                    logger.error(`smithy-language-server failed to start: ${err}`)
                )
            )
        );
        return;
    }

    await activateInTrustedWorkspace(context);
}

async function activateInTrustedWorkspace(context: vscode.ExtensionContext): Promise<void> {
    promptVersionPolicy(context);
    createVersionStatusBarItem(context);
    // Registered before getServer, so the status bar item still works if the server can't be set up.
    context.subscriptions.push(vscode.commands.registerCommand('smithy.toggleVersionPolicy', toggleVersionPolicy));

    // The client rejects requests once it stops or fails to start. While it's starting, requests wait for it.
    const getClient = () =>
        client?.state === lsp.State.Starting || client?.state === lsp.State.Running ? client : undefined;
    // Also registered before getServer, so they work once a version change starts the server.
    const selectorHandler = new SelectorHandler(getClient);

    context.subscriptions.push(
        vscode.workspace.registerTextDocumentContentProvider('smithyjar', new JarFileContentsProvider(getClient)),
        vscode.commands.registerCommand('smithy.runSelector', selectorHandler.run, selectorHandler),
        vscode.commands.registerCommand('smithy.clearSelector', selectorHandler.clear, selectorHandler),
        vscode.workspace.onDidChangeConfiguration((e) => {
            const changed = [
                'smithy.server.version',
                'smithy.server.javaHome',
                'smithy.server.executable',
                'smithy.server.diagnostics.minimumSeverity',
            ].filter((setting) => e.affectsConfiguration(setting));
            if (changed.length > 0) {
                restartServer(context, changed);
            }
        })
    );

    // Start the client. This will also launch the server. Activation completes once the server has
    // initialized, so awaiting activation means the server is ready.
    await queueServerUpdate(async () => {
        const { server, version, executable } = await getServer(context, config.getServerVersion());
        await startClient(server, version, executable);
    });
}

// Runs `update` once the language server's current start or restart, if any, finishes.
function queueServerUpdate(update: () => Promise<void>): Promise<void> {
    const result = serverUpdates.then(update);
    serverUpdates = result.catch(() => {});
    return result;
}

// Stops the running language server, if any, and starts `server`, which runs `version` if the
// extension downloaded it, or `executable` if it's smithy.server.executable.
async function startClient(
    server: lsp.Executable,
    version: string | undefined,
    executable: string | undefined
): Promise<void> {
    if (client) {
        // dispose() throws if the client isn't running, for example because it failed to start.
        await client.dispose().catch((err) => logger.warn(`Couldn't stop smithy-language-server: ${err}`));
    }
    runningServer = undefined;
    updateVersionStatusBarItem();

    const initializationOptions = getInitializationOptions();
    const newClient: lsp.LanguageClient = new lsp.LanguageClient('smithy', 'Smithy', server, {
        outputChannel: logger,
        // Don't switch to output window when the server returns output.
        revealOutputChannelOn: lsp.RevealOutputChannelOn.Never,
        progressOnInitialization: true,

        documentSelector: [
            { language: 'smithy' },
            { scheme: 'smithyjar' },
            { pattern: '**/{smithy-build,.smithy-project}.json' },
        ],

        initializationOptions,

        // The default handler also restarts a server that exits while starting, up to 4 times, each
        // with its own error. Restart only a server that was running.
        errorHandler: {
            error: (error, message, count) => defaultErrorHandler.error(error, message, count),
            closed: () =>
                newClient.isRunning()
                    ? defaultErrorHandler.closed()
                    : { action: lsp.CloseAction.DoNotRestart, handled: true },
        },
    });

    const defaultErrorHandler = newClient.createDefaultErrorHandler();
    client = newClient;
    await client.start();

    // If the server exits while starting and isn't restarted, start() can resolve instead of rejecting,
    // since the client clears its start promise when the connection closes.
    if (!client.isRunning()) {
        throw new Error('smithy-language-server exited while starting.');
    }

    runningServer = {
        launch: JSON.stringify([server.command, server.args, initializationOptions]),
        version,
        executable,
    };
    updateVersionStatusBarItem();
}

// Restarts the language server if the settings resolve to a command or initialization options other
// than the running one's.
// Unless smithy.server.version changed, keeps the running server's version, so latest.release isn't
// resolved again. If a start or restart is running, restarts once it finishes, with the latest settings.
function restartServer(context: vscode.ExtensionContext, changed: string[]): void {
    queueServerUpdate(async () => {
        const version = config.getServerVersion();
        logger.info(`${new Intl.ListFormat('en').format(changed)} changed`);

        let server: lsp.Executable;
        let resolvedVersion: string | undefined;
        let executable: string | undefined;
        try {
            // Download before stopping the running server, which keeps running if this fails.
            const languageServerVersion = changed.includes('smithy.server.version')
                ? version
                : runningServer?.version ?? version;
            ({ server, version: resolvedVersion, executable } = await getServer(context, languageServerVersion));
        } catch (err) {
            // Name the version only if smithy.server.version changed. Errors don't always name it: when
            // the network is down, fetch throws "fetch failed" without the URL.
            const withVersion = changed.includes('smithy.server.version') ? ` with ${version}` : '';
            logger.error(`Couldn't restart smithy-language-server${withVersion}: ${err}`);
            if (!(err instanceof ShownError)) {
                const action = withVersion
                    ? `switch Smithy Language Server to ${version}`
                    : 'restart Smithy Language Server';
                vscode.window.showErrorMessage(`Couldn't ${action}: ${err instanceof Error ? err.message : err}`);
            }
            return;
        }

        // getServer already logged the executable, if any.
        const versionSuffix = resolvedVersion ? ` ${resolvedVersion}` : '';
        if (
            JSON.stringify([server.command, server.args, getInitializationOptions()]) === runningServer?.launch &&
            client?.isRunning()
        ) {
            logger.info(`smithy-language-server${versionSuffix} is already running, not restarting it`);
            return;
        }

        logger.info(`Restarting smithy-language-server${versionSuffix}`);
        // The client shows its own error if the server fails to start.
        await startClient(server, resolvedVersion, executable).catch((err) =>
            logger.error(`smithy-language-server failed to start: ${err}`)
        );
    });
}

// The server reads these only when it starts.
function getInitializationOptions() {
    return {
        'diagnostics.minimumSeverity': config.getServerDiagnosticsMinimumSeverity(),
    };
}

// An error that the extension has already shown to the user.
class ShownError extends Error {}

export function deactivate(): Thenable<void> | undefined {
    if (!client) {
        return undefined;
    }
    return client.stop();
}

async function promptVersionPolicy(context: vscode.ExtensionContext): Promise<void> {
    if (context.globalState.get<boolean>(VERSION_POLICY_PROMPTED_KEY)) {
        return;
    }

    const pinVersion = 'Pin a version';
    const choice = await vscode.window.showInformationMessage(
        'The Smithy extension can automatically use the latest Smithy Language Server, or you can pin a specific version.',
        'Use latest',
        pinVersion
    );

    await context.globalState.update(VERSION_POLICY_PROMPTED_KEY, true);

    if (choice === pinVersion) {
        await pickAndPinVersion();
    }
}

function createVersionStatusBarItem(context: vscode.ExtensionContext): void {
    const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    item.command = 'smithy.toggleVersionPolicy';
    versionStatusBarItem = item;

    updateVersionStatusBarItem();
    item.show();
    context.subscriptions.push(item);

    // Update status bar when configuration changes
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('smithy.server.version') || e.affectsConfiguration('smithy.server.executable')) {
                updateVersionStatusBarItem();
            }
        })
    );
}

// Shows the version that the running language server reports, or else the version that the
// extension downloaded. Servers before 0.11.0 don't report their version.
function updateVersionStatusBarItem(): void {
    const item = versionStatusBarItem;
    const runningVersion = client?.isRunning()
        ? client.initializeResult?.serverInfo?.version ?? runningServer?.version
        : undefined;
    const versionSuffix = runningVersion ? ` v${runningVersion}` : '';
    const executable = runningServer ? runningServer.executable : config.getServerExecutable();

    if (executable) {
        item.text = `$(gear) Smithy LS${versionSuffix} (executable)`;
        item.tooltip = runningVersion
            ? `Smithy Language Server: running v${runningVersion} from smithy.server.executable (${executable}).`
            : `Smithy Language Server: using smithy.server.executable (${executable}).`;
        return;
    }

    const version = config.getServerVersion();
    if (version === LATEST_RELEASE) {
        item.text = `$(check) Smithy LS${versionSuffix} (latest)`;
        item.tooltip = runningVersion
            ? `Smithy Language Server: using v${runningVersion}, the latest release. Click to pin a version.`
            : 'Smithy Language Server: using the latest release. Click to pin a version.';
    } else {
        item.text = '$(pin) Smithy LS v' + (runningVersion ?? version);
        item.tooltip = 'Smithy Language Server: pinned to v' + version + '. Click to switch to latest.';
    }
}

async function fetchAvailableVersions(): Promise<string[]> {
    // Lists the 10 most recently published releases.
    const releasesFeedUrl = 'https://github.com/smithy-lang/smithy-language-server/releases.atom';
    try {
        const response = await fetch(releasesFeedUrl);
        const responseText = await response.text();
        const releasesFeed = new DOMParser().parseFromString(responseText, 'text/xml');

        // Each entry's id ends with the release tag, e.g. tag:github.com,2008:Repository/318516123/0.10.0.
        // Only versions with a release zip can be downloaded.
        return Array.from(
            releasesFeed.getElementsByTagName('entry'),
            (entry) => entry.getElementsByTagName('id')[0]?.textContent?.split('/').pop() ?? ''
        )
            .filter(isSupportedVersion)
            .sort(compareVersions)
            .reverse();
    } catch {
        return [];
    }
}

async function pickAndPinVersion(): Promise<void> {
    const versions = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Fetching available versions...' },
        () => fetchAvailableVersions()
    );

    if (versions.length === 0) {
        vscode.window.showErrorMessage('Could not fetch Smithy Language Server versions from GitHub releases.');
        return;
    }

    const picked = await vscode.window.showQuickPick(versions, {
        placeHolder: 'Select a Smithy Language Server version to pin',
    });

    if (picked) {
        await setServerVersion(picked);
    }
}

async function toggleVersionPolicy(): Promise<void> {
    if (config.getServerVersion() === LATEST_RELEASE) {
        await pickAndPinVersion();
    } else {
        await setServerVersion(undefined);
    }
}

async function setServerVersion(version: string | undefined): Promise<void> {
    await vscode.workspace
        .getConfiguration('smithy')
        .update('server.version', version, vscode.ConfigurationTarget.Global);
}

// Returns the command that runs the language server `languageServerVersion` (an exact version, or
// latest.release), and the version it runs if the extension downloaded it, or the
// smithy.server.executable it runs.
async function getServer(
    context: vscode.ExtensionContext,
    languageServerVersion: string
): Promise<{ server: lsp.Executable; version?: string; executable?: string }> {
    const serverExecutable = config.getServerExecutable();
    if (serverExecutable) {
        logger.info(`Using configured language server executable: ${serverExecutable}`);

        // Check before the running server, if any, is stopped. Otherwise the client only fails to spawn
        // the executable after that.
        const problem = findExecutableProblem(serverExecutable);
        if (problem) {
            const message = `smithy.server.executable is set to ${serverExecutable}, but it ${problem}.`;
            vscode.window.showErrorMessage(message);
            throw new ShownError(message);
        }

        if (process.platform === 'win32' && /\.(bat|cmd)$/i.test(serverExecutable)) {
            // cmd.exe expands %~dp0 to the wrong directory for a quoted batch file that it finds on PATH,
            // so run the full path.
            const path =
                basename(serverExecutable) === serverExecutable
                    ? (process.env.PATH ?? '')
                          .split(delimiter)
                          .map((dir) => join(dir, serverExecutable))
                          .find((file) => existsSync(file)) ?? serverExecutable
                    : serverExecutable;
            // Node can only run .bat and .cmd files through a shell. Quote the path, which may contain spaces.
            return { server: { command: `"${path}"`, options: { shell: true } }, executable: serverExecutable };
        }
        return { server: { command: serverExecutable }, executable: serverExecutable };
    }

    if (languageServerVersion !== LATEST_RELEASE && !isSupportedVersion(languageServerVersion)) {
        promptUnsupportedVersion(languageServerVersion);
        throw new ShownError(`Unsupported smithy-language-server version: ${languageServerVersion}`);
    }

    const javaHome = config.getServerJavaHome();
    const javaExecutable = javaHome && join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
    if (javaExecutable && !existsSync(javaExecutable)) {
        const message = `smithy.server.javaHome is set to ${javaHome}, but ${javaExecutable} doesn't exist.`;
        vscode.window.showErrorMessage(message);
        throw new ShownError(message);
    }

    const { version, launchScript, classpath } = await downloadLanguageServerIfRequired(
        context.globalStoragePath,
        languageServerVersion
    );
    if (javaExecutable) {
        // The launch scripts always use the bundled Java runtime, so run the server's main class directly.
        logger.info(`Using smithy-language-server ${version} with ${javaExecutable}`);
        return {
            server: { command: javaExecutable, args: ['-cp', classpath, 'software.amazon.smithy.lsp.Main'] },
            version,
        };
    }
    logger.info(`Using smithy-language-server ${version} at ${launchScript}`);

    if (process.platform === 'win32') {
        // Node can only run .bat files through a shell. Quote the path, which may contain spaces.
        return { server: { command: `"${launchScript}"`, options: { shell: true } }, version };
    }

    return { server: { command: launchScript }, version };
}

// Why `executable`, a path or a name on PATH, can't be found as an executable file, or undefined if it
// can. On Windows, it may also omit .com or .exe. Only checks execute permission, so the client still
// reports other reasons it can't spawn the executable.
function findExecutableProblem(executable: string): string | undefined {
    // The client runs the server in the first workspace folder.
    const folder = vscode.workspace.workspaceFolders?.[0];
    const cwd = folder?.uri.scheme === 'file' ? folder.uri.fsPath : process.cwd();

    const win32 = process.platform === 'win32';
    // Windows also looks for a name in the current directory, and strips quotes from PATH entries.
    const dirs =
        basename(executable) === executable
            ? [
                  ...(win32 ? [''] : []),
                  ...(process.env.PATH ?? '')
                      .split(delimiter)
                      .map((dir) => (win32 ? dir.replace(/^["']|["']$/g, '') : dir)),
              ]
            : [''];
    // Like spawn on Windows, which ignores PATHEXT: it runs a name as given only if it has an
    // extension, and otherwise tries .com and .exe.
    const hasExtension = basename(executable).slice(0, -1).includes('.');
    const extensions = win32 ? [...(hasExtension ? [''] : []), '.com', '.exe'] : [''];

    if (dirs.some((dir) => extensions.some((extension) => isExecutable(resolve(cwd, dir, executable + extension))))) {
        return undefined;
    }
    if (basename(executable) === executable) {
        const found = dirs.some((dir) =>
            extensions.some((extension) => isFile(resolve(cwd, dir, executable + extension)))
        );
        return found ? "isn't executable" : "isn't on PATH";
    }
    if (isDirectory(resolve(cwd, executable))) {
        return 'is a directory';
    }
    return existsSync(resolve(cwd, executable)) ? "isn't executable" : "doesn't exist";
}

// Whether `path` is a file that the user can run. Like spawn, which skips files without execute
// permission when it searches PATH. Windows has no execute permission.
function isExecutable(path: string): boolean {
    try {
        if (process.platform !== 'win32') {
            accessSync(path, constants.X_OK);
        }
    } catch {
        return false;
    }
    return isFile(path);
}

function isFile(path: string): boolean {
    try {
        return statSync(path).isFile();
    } catch {
        // For example, it doesn't exist, or a PATH directory can't be read.
        return false;
    }
}

function isDirectory(path: string): boolean {
    try {
        return statSync(path).isDirectory();
    } catch {
        return false;
    }
}

async function promptUnsupportedVersion(version: string): Promise<void> {
    const pickVersion = 'Pick a version';
    const choice = await vscode.window.showErrorMessage(
        `Smithy Language Server ${version} isn't supported. Pick version ${MINIMUM_VERSION} or later, ` +
            'or set smithy.server.executable to run your own installation.',
        pickVersion
    );
    if (choice === pickVersion) {
        await pickAndPinVersion();
    }
}
