import { existsSync } from 'node:fs';

import * as vscode from 'vscode';
import * as lsp from 'vscode-languageclient/node';

import * as config from './config.ts';
import downloadLanguageServerIfRequired, {
    fetchText,
    isSupportedVersion,
    MINIMUM_VERSION,
    parseReleasesFeed,
    type Fallback,
} from './download-language-server.ts';
import JarFileContentsProvider from './jar-file-contents.ts';
import { logger } from './logger.ts';
import { bugReportUrl, serverVersionField } from './report-issue.ts';
import SelectorHandler from './selector.ts';
import {
    clearPidOnExit,
    downloadedServerCommand,
    executableCommand,
    findExecutableProblem,
    hostEnvironment,
    javaExecutablePath,
    launchOf,
    restartVersion,
    watchStartupOutput,
} from './server.ts';
import { getVersionStatus } from './status-bar.ts';

let client: lsp.LanguageClient | undefined;

// The running language server: its command, args, and initialization options, its version if the
// extension downloaded it, the smithy.server.version and smithy.server.executable values it was
// started for, and why it runs an installed version instead of the latest release, if it does.
let runningServer:
    | {
          launch: string;
          version: string | undefined;
          versionSetting: string;
          executable: string | undefined;
          fallback: Fallback | undefined;
      }
    | undefined;

// Why no language server is running, if it couldn't be set up or started, or it stopped.
let stopReason: string | undefined;

// Shows the client's state in the language status item.
let clientStateListener: vscode.Disposable | undefined;

let versionStatusItem: vscode.LanguageStatusItem;

// Settles once the language server's current start or restart, if any, finishes.
let serverUpdates: Promise<unknown> = Promise.resolve();

// The extension's global state, which is shared by every window.
let globalState: vscode.Memento;

const VERSION_POLICY_PROMPTED_KEY = 'smithy.versionPolicyPrompted';
// The versions that the version picker last fetched.
const AVAILABLE_VERSIONS_KEY = 'smithy.availableVersions';
// The last attempt to resolve latest.release.
const LATEST_VERSION_KEY = 'smithy.latestVersion';
const LATEST_RELEASE = 'latest.release';

// The documents that the language server handles, which also show the language status item.
const DOCUMENT_SELECTOR = [
    { language: 'smithy' },
    { scheme: 'smithyjar' },
    { pattern: '**/{smithy-build,.smithy-project}.json' },
];

export async function activate(context: vscode.ExtensionContext) {
    // The client doesn't dispose a channel passed in via options, so we own its lifecycle.
    context.subscriptions.push(logger);
    // Registered before the workspace trust check and server setup, so it works when the server doesn't start.
    context.subscriptions.push(vscode.commands.registerCommand('smithy.reportIssue', () => reportIssue(context)));

    // The language server loads the project's dependencies, and Smithy runs trait and validator classes
    // from them, so starting it can run code from the workspace.
    if (!vscode.workspace.isTrusted) {
        logger.info("The workspace isn't trusted. smithy-language-server will start once you trust it.");
        context.subscriptions.push(
            vscode.workspace.onDidGrantWorkspaceTrust(() =>
                activateInTrustedWorkspace(context).catch((err: unknown) => {
                    if (!(err instanceof ReportedError)) {
                        logger.error(`smithy-language-server failed to start: ${String(err)}`);
                    }
                })
            )
        );
        return;
    }

    await activateInTrustedWorkspace(context);
}

async function activateInTrustedWorkspace(context: vscode.ExtensionContext): Promise<void> {
    globalState = context.globalState;
    void promptVersionPolicy(context);
    createVersionStatusItem(context);
    // Registered before getServer, so the language status item's command still works if the server can't be set up.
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
                restartServer(context, changed, `${new Intl.ListFormat('en').format(changed)} changed`);
            }
        })
    );

    // Start the client. This will also launch the server. Activation completes once the server has
    // initialized, so awaiting activation means the server is ready.
    await queueServerUpdate(async () => {
        const versionSetting = config.getServerVersion();
        let server: lsp.Executable;
        let version: string | undefined;
        let executable: string | undefined;
        let fallback: Fallback | undefined;
        try {
            ({ server, version, executable, fallback } = await getServer(context, versionSetting));
        } catch (err) {
            if (err instanceof ShownError) {
                throw err;
            }

            // Shown here rather than in getServer, since restarts show their own error. Retry restarts
            // the server like a smithy.server.version change, which keeps a server that a later change
            // started if it runs the same version.
            logger.error(`Couldn't download smithy-language-server ${versionSetting}: ${String(err)}`);
            void showServerError(
                `Couldn't download ${serverName(versionSetting)}: ${err instanceof Error ? err.message : String(err)}`,
                () => {
                    restartServer(context, ['smithy.server.version'], 'Retrying the smithy-language-server download');
                }
            );
            throw new ReportedError(err instanceof Error ? err.message : String(err), { cause: err });
        }

        await startClient(server, version, versionSetting, executable, fallback);
    }).catch((err: unknown) => {
        showStopReason(err);
        throw err;
    });
}

// Opens the bug report form with the extension, language server, editor and OS versions filled in.
async function reportIssue(context: vscode.ExtensionContext): Promise<void> {
    const url = bugReportUrl({
        extensionVersion: context.extension.packageJSON.version,
        serverVersion: serverVersionField(
            config.getServerVersion(),
            config.getServerExecutable(),
            runningServer && {
                version: client?.initializeResult?.serverInfo?.version ?? runningServer.version,
                executable: runningServer.executable,
            }
        ),
        editor: `${vscode.env.appName} ${vscode.version}`,
        os: `${process.platform} ${process.arch}`,
    });

    await vscode.env.openExternal(vscode.Uri.parse(url));
}

// Shows `message` with a Retry button, which calls `retry`, and a button that shows the Smithy output channel.
async function showServerError(message: string, retry: () => void): Promise<void> {
    const choice = await vscode.window.showErrorMessage(message, 'Retry', 'Show Output');
    if (choice === 'Retry') {
        retry();
    } else if (choice === 'Show Output') {
        logger.show();
    }
}

// How messages name the language server `version`, a smithy.server.version value.
function serverName(version: string): string {
    return version === LATEST_RELEASE ? 'the latest Smithy Language Server' : `Smithy Language Server ${version}`;
}

// Runs `update` once the language server's current start or restart, if any, finishes.
function queueServerUpdate(update: () => Promise<void>): Promise<void> {
    const result = serverUpdates.then(update);
    serverUpdates = result.catch(() => {});
    return result;
}

// Logs the server's pid when it starts and exits, and its stdout if it exits before it answers
// initialize. Keeps the client from force killing another process that got the pid of a server that
// exited.
class SmithyLanguageClient extends lsp.LanguageClient {
    protected override async createMessageTransports(encoding: string): Promise<lsp.MessageTransports> {
        const transports = await super.createMessageTransports(encoding);
        if (this.serverProcess) {
            const pid = this.serverProcess.pid;
            logger.info(`Started smithy-language-server with PID ${pid}`);
            this.serverProcess.once('exit', () => logger.info(`smithy-language-server with PID ${pid} exited`));
            clearPidOnExit(this.serverProcess);

            const stopWatching = watchStartupOutput(this.serverProcess, (message) => logger.error(message));
            // The client is starting, so the next state is the start's outcome. A failed start can
            // change state before the process closes, so only stop watching once it's running.
            const running = this.onDidChangeState(({ newState }) => {
                running.dispose();
                if (newState === lsp.State.Running) {
                    stopWatching();
                }
            });
        }

        return transports;
    }
}

// Stops the running language server, if any, and starts `server`, which runs `version` if the
// extension downloaded it, or `executable` if it's smithy.server.executable. `versionSetting` is the
// smithy.server.version value it's started for, and `fallback` is why it runs an installed version
// instead of the latest release, if it does.
async function startClient(
    server: lsp.Executable,
    version: string | undefined,
    versionSetting: string,
    executable: string | undefined,
    fallback: Fallback | undefined
): Promise<void> {
    if (client) {
        // Otherwise the language status item shows the server as stopped while it restarts.
        clientStateListener?.dispose();
        // dispose() throws if the client isn't running, for example because it failed to start.
        await client
            .dispose()
            .catch((err: unknown) => logger.warn(`Couldn't stop smithy-language-server: ${String(err)}`));
    }
    runningServer = undefined;
    stopReason = undefined;
    updateVersionStatusItem();

    const initializationOptions = getInitializationOptions();
    const newClient: lsp.LanguageClient = new SmithyLanguageClient('smithy', 'Smithy', server, {
        outputChannel: logger,
        // Don't switch to output window when the server returns output.
        revealOutputChannelOn: lsp.RevealOutputChannelOn.Never,
        progressOnInitialization: true,

        documentSelector: DOCUMENT_SELECTOR,

        initializationOptions,

        // The default handler also restarts a server that exits while starting, up to 4 times, each
        // with its own error. Restart only a server that was running.
        errorHandler: {
            error: (error, message, count) => {
                // The server's input closed, for example because the server exited. Let the client handle
                // the connection closing, which restarts the server like any other crash. The default
                // handler would stop the client instead, so the server wouldn't restart.
                if (newClient.serverProcess?.stdin?.writable === false) {
                    return { action: lsp.ErrorAction.Continue, handled: true };
                }

                return defaultErrorHandler.error(error, message, count);
            },
            closed: async () => {
                if (!newClient.isRunning()) {
                    return { action: lsp.CloseAction.DoNotRestart, handled: true };
                }

                const result = await defaultErrorHandler.closed();
                // For example, the server crashed 5 times in the last 3 minutes.
                closedMessage = result.message;
                return result;
            },
        },
    });

    const defaultErrorHandler = newClient.createDefaultErrorHandler();
    let closedMessage: string | undefined;
    client = newClient;
    // Shows the server as stopped if it fails to start, or if it crashes and isn't restarted.
    clientStateListener = newClient.onDidChangeState(({ newState }) => {
        if (newState === lsp.State.Starting || newState === lsp.State.Running) {
            stopReason = undefined;
        } else {
            stopReason = closedMessage ?? 'smithy-language-server stopped. See the output for more information.';
        }
        updateVersionStatusItem();
    });
    await client.start();

    // If the server exits while starting and isn't restarted, start() can resolve instead of rejecting,
    // since the client clears its start promise when the connection closes.
    if (!client.isRunning()) {
        throw new Error('smithy-language-server exited while starting.');
    }

    runningServer = { launch: launchOf(server, initializationOptions), version, versionSetting, executable, fallback };
    updateVersionStatusItem();
}

// Restarts the language server if the settings resolve to a command or initialization options other
// than the running one's.
// If a start or restart is running, restarts once it finishes, with the latest settings.
// Logs `message` when the restart runs.
function restartServer(context: vscode.ExtensionContext, changed: string[], message: string): void {
    void queueServerUpdate(async () => {
        const version = config.getServerVersion();
        logger.info(message);

        let server: lsp.Executable;
        let resolvedVersion: string | undefined;
        let executable: string | undefined;
        let fallback: Fallback | undefined;
        try {
            // Download before stopping the running server, which keeps running if this fails.
            const languageServerVersion = restartVersion(changed, version, runningServer?.version);
            ({
                server,
                version: resolvedVersion,
                executable,
                fallback,
            } = await getServer(context, languageServerVersion));
        } catch (err) {
            // Name the version only if smithy.server.version changed. Errors don't always name it: when
            // the network is down, fetch throws "fetch failed" without the URL.
            const withVersion = changed.includes('smithy.server.version') ? ` with ${version}` : '';
            // With no server running, nothing is switched or restarted. getServer's other errors come
            // from the download.
            const downloadFailed = !runningServer && !(err instanceof ShownError);
            logger.error(
                downloadFailed
                    ? `Couldn't download smithy-language-server ${version}: ${String(err)}`
                    : `Couldn't restart smithy-language-server${withVersion}: ${String(err)}`
            );
            if (!(err instanceof ShownError)) {
                const action = downloadFailed
                    ? `download ${serverName(version)}`
                    : withVersion
                      ? `switch Smithy Language Server to ${version}`
                      : 'restart Smithy Language Server';
                void showServerError(`Couldn't ${action}: ${err instanceof Error ? err.message : String(err)}`, () => {
                    restartServer(
                        context,
                        changed,
                        `Retrying the smithy-language-server ${downloadFailed ? 'download' : 'restart'}`
                    );
                });
            }

            // If no server is running, this is now why.
            if (stopReason) {
                showStopReason(err);
            }
            return;
        }

        // Like its version, a restart for another setting keeps the setting the server was started for,
        // and, if it reruns the downloaded version, why that's an installed version instead of the latest
        // release.
        const versionSetting = restartVersion(changed, version, runningServer?.versionSetting);
        if (runningServer?.version && !changed.includes('smithy.server.version')) {
            fallback = runningServer.fallback;
        }
        // getServer already logged the executable, if any.
        const versionSuffix = resolvedVersion ? ` ${resolvedVersion}` : '';
        if (
            runningServer &&
            launchOf(server, getInitializationOptions()) === runningServer.launch &&
            client?.isRunning()
        ) {
            logger.info(`smithy-language-server${versionSuffix} is already running, not restarting it`);
            // For example, smithy.server.version changed to latest.release, which is the running version.
            runningServer.versionSetting = versionSetting;
            runningServer.fallback = fallback;
            updateVersionStatusItem();
            return;
        }

        logger.info(`Restarting smithy-language-server${versionSuffix}`);
        // The client shows its own error if the server fails to start.
        await startClient(server, resolvedVersion, versionSetting, executable, fallback).catch((err: unknown) => {
            logger.error(`smithy-language-server failed to start: ${String(err)}`);
            showStopReason(err);
        });
    });
}

// Shows `err` in the language status item as why no language server is running.
function showStopReason(err: unknown): void {
    stopReason = err instanceof Error ? err.message : String(err);
    updateVersionStatusItem();
}

// The server reads these only when it starts.
function getInitializationOptions() {
    return {
        'diagnostics.minimumSeverity': config.getServerDiagnosticsMinimumSeverity(),
    };
}

// An error that the extension has already shown to the user.
class ShownError extends Error {}

// An error that the extension has already logged and shown to the user.
class ReportedError extends Error {}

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

    // smithy.server.version is ignored while smithy.server.executable is set, so ask on the first
    // activation without it.
    if (config.getServerExecutable()) {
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

// Shows the language server's status next to the language mode while a document that the server
// handles is the active editor.
function createVersionStatusItem(context: vscode.ExtensionContext): void {
    const item = vscode.languages.createLanguageStatusItem('smithy.server', DOCUMENT_SELECTOR);
    item.name = 'Smithy Language Server';
    versionStatusItem = item;

    updateVersionStatusItem();
    context.subscriptions.push(item);

    // Update the item when configuration changes
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('smithy.server.version') || e.affectsConfiguration('smithy.server.executable')) {
                updateVersionStatusItem();
            }
        })
    );
}

// Shows the version that the running language server reports, or else the version that the
// extension downloaded. Servers before 0.11.0 don't report their version.
function updateVersionStatusItem(): void {
    const item = versionStatusItem;
    const running = runningServer && {
        versionSetting: runningServer.versionSetting,
        executable: runningServer.executable,
        fallback: runningServer.fallback,
        version: client?.isRunning()
            ? (client.initializeResult?.serverInfo?.version ?? runningServer.version)
            : undefined,
    };
    const { text, detail, severity } = getVersionStatus(
        config.getServerVersion(),
        config.getServerExecutable(),
        running,
        stopReason
    );
    item.text = text;
    item.detail = detail;
    item.severity = {
        information: vscode.LanguageStatusSeverity.Information,
        warning: vscode.LanguageStatusSeverity.Warning,
        error: vscode.LanguageStatusSeverity.Error,
    }[severity];
    // smithy.server.version is ignored while smithy.server.executable is set. Otherwise the title says
    // what toggleVersionPolicy does for the setting.
    if (config.getServerExecutable()) {
        item.command = undefined;
    } else {
        const title = config.getServerVersion() === LATEST_RELEASE ? 'Pin a Version' : 'Use Latest';
        item.command = { command: 'smithy.toggleVersionPolicy', title };
    }
}

// Returns undefined if the releases feed can't be fetched or parsed.
async function fetchAvailableVersions(): Promise<string[] | undefined> {
    // Lists the 10 most recently published releases.
    const releasesFeedUrl = 'https://github.com/smithy-lang/smithy-language-server/releases.atom';
    try {
        return parseReleasesFeed(await fetchText(releasesFeedUrl, logger));
    } catch (err) {
        logger.warn(`Couldn't fetch or parse the smithy-language-server releases feed: ${String(err)}`);
        return undefined;
    }
}

// Fetches the available versions, and stores them for the version picker unless there are none.
async function fetchAndStoreAvailableVersions(): Promise<string[] | undefined> {
    const versions = await fetchAvailableVersions();
    if (versions?.length) {
        await globalState
            .update(AVAILABLE_VERSIONS_KEY, versions)
            .then(undefined, (err: unknown) =>
                logger.warn(`Couldn't store the smithy-language-server versions: ${String(err)}`)
            );
    }

    return versions;
}

async function pickAndPinVersion(): Promise<void> {
    // Filtered again, since a newer extension may support fewer versions than the one that stored them.
    let versions = globalState.get<string[]>(AVAILABLE_VERSIONS_KEY)?.filter(isSupportedVersion);
    if (versions?.length) {
        // Shows the stored versions right away, and fetches them again so the next pick lists newer releases.
        void fetchAndStoreAvailableVersions();
    } else {
        versions = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'Fetching available versions...' },
            () => fetchAndStoreAvailableVersions()
        );
    }

    if (!versions) {
        vscode.window.showErrorMessage('Could not fetch Smithy Language Server versions from GitHub releases.');
        return;
    }

    if (versions.length === 0) {
        vscode.window.showErrorMessage(
            `Found no Smithy Language Server version ${MINIMUM_VERSION} or later in GitHub releases.`
        );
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
    if (config.getServerExecutable()) {
        vscode.window.showInformationMessage('smithy.server.version is ignored while smithy.server.executable is set.');
        return;
    }

    if (config.getServerVersion() === LATEST_RELEASE) {
        await pickAndPinVersion();
    } else {
        await setServerVersion(undefined);
    }
}

async function setServerVersion(version: string | undefined): Promise<void> {
    const smithyConfig = vscode.workspace.getConfiguration('smithy');
    // A workspace setting overrides the user setting, so update the workspace setting if there is one.
    if (smithyConfig.inspect('server.version')?.workspaceValue !== undefined) {
        await smithyConfig.update('server.version', version ?? LATEST_RELEASE, vscode.ConfigurationTarget.Workspace);
        return;
    }

    await smithyConfig.update('server.version', version, vscode.ConfigurationTarget.Global);
}

// Returns the command that runs the language server `languageServerVersion` (an exact version, or
// latest.release), and the version it runs if the extension downloaded it, or the
// smithy.server.executable it runs. For latest.release, also returns why it runs an installed version
// instead of the latest release, if it does.
async function getServer(
    context: vscode.ExtensionContext,
    languageServerVersion: string
): Promise<{ server: lsp.Executable; version?: string; executable?: string; fallback?: Fallback }> {
    const serverExecutable = config.getServerExecutable();
    if (serverExecutable) {
        logger.info(`Using configured language server executable: ${serverExecutable}`);

        // The client runs the server in the first workspace folder.
        const folder = vscode.workspace.workspaceFolders?.[0];
        const cwd = folder?.uri.scheme === 'file' ? folder.uri.fsPath : process.cwd();
        const environment = hostEnvironment();

        // Check before the running server, if any, is stopped. Otherwise the client only fails to spawn
        // the executable after that.
        const problem = findExecutableProblem(serverExecutable, cwd, environment);
        if (problem) {
            const message = `smithy.server.executable is set to ${serverExecutable}, but it ${problem}.`;
            vscode.window.showErrorMessage(message);
            throw new ShownError(message);
        }

        return { server: executableCommand(serverExecutable, cwd, environment), executable: serverExecutable };
    }

    if (languageServerVersion !== LATEST_RELEASE && !isSupportedVersion(languageServerVersion)) {
        void promptUnsupportedVersion(languageServerVersion);
        throw new ShownError(`Unsupported smithy-language-server version: ${languageServerVersion}`);
    }

    const javaHome = config.getServerJavaHome();
    const javaExecutable = javaHome && javaExecutablePath(javaHome, process.platform);
    if (javaExecutable && !existsSync(javaExecutable)) {
        const message = `smithy.server.javaHome is set to ${javaHome}, but ${javaExecutable} doesn't exist.`;
        vscode.window.showErrorMessage(message);
        throw new ShownError(message);
    }

    const { version, launchScript, classpath, fallback } = await downloadLanguageServerIfRequired(
        context.globalStorageUri.fsPath,
        languageServerVersion,
        logger,
        {
            extensionVersion: context.extension.packageJSON.version,
            get: () => context.globalState.get(LATEST_VERSION_KEY),
            update: (latestVersion) => context.globalState.update(LATEST_VERSION_KEY, latestVersion),
        }
    );
    if (javaExecutable) {
        logger.info(`Using smithy-language-server ${version} with ${javaExecutable}`);
    } else {
        logger.info(`Using smithy-language-server ${version} at ${launchScript}`);
    }

    return {
        server: downloadedServerCommand({ launchScript, classpath }, javaExecutable, process.platform),
        version,
        fallback,
    };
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
