import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'fs';
import { delimiter, resolve } from 'path';
import { pathToFileURL } from 'url';

import { runTests, downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath } from '@vscode/test-electron';
import * as assert from 'assert';

// Each directory under tests/ with a workspace is a suite, which runs the *.test.ts files in its
// directory against tests/<suite>/workspace. A suite can also have a settings.ts, whose default
// export returns user settings for its run, and whose optional `env` export returns environment
// variables for its extension host. To save starting VS Code and the language server for
// every suite, suites share one VS Code instance, opened on a multi-root workspace with each suite's
// workspace as a folder.
const suites = readdirSync(import.meta.dirname)
    .filter((name) => existsSync(resolve(import.meta.dirname, name, 'workspace')))
    .sort();

// Suites that need their own VS Code instance:
// - activation-none: checks that the extension doesn't activate until a Smithy document opens.
//   The other suites' files would activate it at startup.
// - activation-smithy-build: checks that smithy-build.json alone activates the extension, which the
//   other suites' .smithy files would also do.
// - activation-smithy-file: checks that a .smithy file alone activates the extension, which the
//   other suites' smithy-build.json files would also do.
// - activation-smithy-project: checks that .smithy-project.json alone activates the extension, which
//   the other suites' files would also do.
// - Suites with a settings.ts, since user settings apply to the whole instance.
const isolatedSuites = [
    'activation-none',
    'activation-smithy-build',
    'activation-smithy-file',
    'activation-smithy-project',
    ...suites.filter((suite) => existsSync(resolve(import.meta.dirname, suite, 'settings.ts'))),
];

async function go() {
    const extensionDevelopmentPath = resolve(import.meta.dirname, '..');
    // VS Code version to test against, such as `1.114.0`. Defaults to the latest Stable release.
    const version = process.env.VSCODE_TEST_VERSION || 'stable';
    console.log(`Running extension tests against VS Code ${version}`);

    // TODO: Remove this check once the minimum VS Code version (engines.vscode) is 1.147.0 or later.
    const [major, minor] = version.split('.').map(Number);
    const supportsHiddenWindow = version === 'stable' || major > 1 || minor >= 147;

    // VS Code prints its own log to stdout during extension tests. To keep the test output readable:
    // - An empty built-in extensions folder skips scanning built-ins such as Copilot Chat, whose API
    //   proposal mismatch is otherwise logged in full for every suite.
    // - Disabling AI features in user settings stops the chat and agent host services from logging.
    const testDataPath = resolve(extensionDevelopmentPath, '.vscode-test');
    const builtinExtensionsDir = resolve(testDataPath, 'empty-builtin-extensions');
    mkdirSync(builtinExtensionsDir, { recursive: true });

    const userDataDir = resolve(testDataPath, 'user-data');
    mkdirSync(resolve(userDataDir, 'User'), { recursive: true });

    // Resolve and download VS Code once, rather than have runTests log the lookup for every suite.
    const vscodeExecutablePath = await downloadAndUnzipVSCode(version);
    const sharedSuites = suites.filter((suite) => !isolatedSuites.includes(suite));
    const sharedWorkspace = resolve(testDataPath, 'suites.code-workspace');
    writeFileSync(
        sharedWorkspace,
        JSON.stringify({
            folders: sharedSuites.map((suite) => ({ path: resolve(import.meta.dirname, suite, 'workspace') })),
        })
    );

    // Confirm that bundled and vsce packaged extension can be installed. Suites with workspace trust
    // run the installed extension. It's installed in its own folder, so the other suites run only the
    // extension under development.
    const trustExtensionsDir = resolve(testDataPath, 'trust-extensions');
    const [cli] = resolveCliArgsFromVSCodeExecutablePath(vscodeExecutablePath, { reuseMachineInstall: true });

    const installArgs = [
        `--extensions-dir=${trustExtensionsDir}`,
        `--user-data-dir=${userDataDir}`,
        '--install-extension',
        'smithy-vscode.vsix',
        '--force',
    ];
    // On Windows the CLI is a .cmd file, which Node can only run through a shell. Quote each
    // argument, since the paths may contain spaces.
    const result =
        process.platform === 'win32'
            ? spawnSync([cli, ...installArgs].map((arg) => `"${arg}"`).join(' '), { encoding: 'utf-8', shell: true })
            : spawnSync(cli, installArgs, { encoding: 'utf-8' });

    assert.equal(result.status, 0);
    assert.match(result.stdout, /Extension 'smithy-vscode.vsix' was successfully installed./);

    const runs = [
        ...suites
            .filter((suite) => isolatedSuites.includes(suite))
            .map((suite) => ({
                suites: [suite],
                workspace: resolve(import.meta.dirname, suite, 'workspace'),
                settingsPath: resolve(import.meta.dirname, suite, 'settings.ts'),
            })),
        { suites: sharedSuites, workspace: sharedWorkspace, settingsPath: undefined },
    ];

    for (const run of runs) {
        // Load the settings only now, since they may depend on earlier runs, such as the language
        // server they downloaded.
        let settings: Record<string, unknown> = {};
        let env = {};

        if (run.settingsPath && existsSync(run.settingsPath)) {
            const { default: getSettings, env: getEnv } = await import(pathToFileURL(run.settingsPath).href);
            settings = await getSettings({ testDataPath, userDataDir });
            env = getEnv?.({ testDataPath, userDataDir }) ?? {};
        }

        writeFileSync(
            resolve(userDataDir, 'User', 'settings.json'),
            JSON.stringify({
                'chat.disableAIFeatures': true,
                ...settings,
            })
        );

        const workspaceTrust = settings['security.workspace.trust.enabled'] === true;
        await (workspaceTrust ? runTestsWithWorkspaceTrust : runTests)({
            vscodeExecutablePath,
            // The empty built-in extensions folder has no JSON language, so smithy-build.json would
            // open as plain text, and the client wouldn't sync it with the language server. This
            // extension only declares the JSON language.
            extensionDevelopmentPath: [
                // VS Code doesn't apply Restricted Mode to extensions under development.
                ...(workspaceTrust ? [] : [extensionDevelopmentPath]),
                resolve(import.meta.dirname, 'json-language-extension'),
            ],
            extensionTestsPath: resolve(import.meta.dirname, 'helper.ts'),
            extensionTestsEnv: {
                ...env,
                SUITE_DIRS: run.suites.map((suite) => resolve(import.meta.dirname, suite)).join(delimiter),
            },
            launchArgs: [
                run.workspace,
                // xvfb has no GPU, so Chromium otherwise logs GPU process init errors.
                '--disable-gpu',
                `--builtin-extensions-dir=${builtinExtensionsDir}`,
                `--user-data-dir=${userDataDir}`,
                ...(workspaceTrust ? [`--extensions-dir=${trustExtensionsDir}`] : []),
                // VS Code logs its own info messages (startup, storage, accounts, extension host)
                // for every suite. Only show warnings and errors. This also hides extension host
                // stdout, so helper.ts writes the test report to stderr.
                '--log=warn',
                // The Smithy output channel isn't in the test output, so log it in full, including
                // LSP message traces. CI uploads the logs when the tests fail.
                '--log=smithy.smithy-vscode-extension:trace',
                // Keep test windows hidden so they don't take focus.
                ...(supportsHiddenWindow ? ['--hidden-window'] : []),
            ],
        });
    }
}

// Runs VS Code with @vscode/test-electron 3.1.0's runTests arguments, except --disable-workspace-trust.
// TODO: Use runTests once it can keep workspace trust enabled (microsoft/vscode-test#381).
function runTestsWithWorkspaceTrust(options: Parameters<typeof runTests>[0]): void {
    assert.ok(options.vscodeExecutablePath);

    const args = [
        ...(options.launchArgs ?? []),
        '--no-sandbox',
        '--disable-gpu-sandbox',
        '--disable-updates',
        '--skip-welcome',
        '--skip-release-notes',
        '--no-cached-data',
        `--extensionTestsPath=${options.extensionTestsPath}`,
        ...[options.extensionDevelopmentPath]
            .flat()
            .map((developmentPath) => `--extensionDevelopmentPath=${developmentPath}`),
    ];

    const { status, signal } = spawnSync(options.vscodeExecutablePath, args, {
        env: { ...process.env, ...options.extensionTestsEnv },
        stdio: 'inherit',
    });

    console.log(`Exit code:   ${status ?? signal}`);
    if (status !== 0) {
        throw new Error(`VS Code exited with ${status ?? signal}`);
    }
}

go().catch((err) => {
    console.error('Test Failure');
    console.log(err);
    process.exit(1);
});
