import { type ChildProcess, spawn, spawnSync } from 'child_process';
import { once } from 'events';
import { appendFileSync, existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'fs';
import { availableParallelism, constants } from 'os';
import { delimiter, resolve } from 'path';
import { setTimeout } from 'timers/promises';
import { pathToFileURL } from 'url';

import {
    downloadAndUnzipVSCode,
    resolveCliArgsFromVSCodeExecutablePath,
    type TestOptions,
} from '@vscode/test-electron';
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

    // Each run has its own user data directory, since VS Code runs one instance per directory, but they
    // share the extension's global storage here, so the language server is downloaded once.
    const userDataDir = resolve(testDataPath, 'user-data');
    const extensionStorage = resolve(userDataDir, 'User', 'globalStorage', 'smithy.smithy-vscode-extension');
    mkdirSync(extensionStorage, { recursive: true });

    // Resolve and download VS Code once, rather than for every run.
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

    // The shared run goes first, on its own, since it downloads the language server, which the
    // java-home and server-executable settings.ts copy. The isolated runs then run in parallel,
    // slowest first, since the last one to finish sets the total time.
    const slowSuites = ['server-version', 'server-executable', 'java-home'];
    const startOrder = (suite: string) => (slowSuites.includes(suite) ? slowSuites.indexOf(suite) : slowSuites.length);
    const runs = [
        { suites: sharedSuites, workspace: sharedWorkspace, settingsPath: undefined },
        ...suites
            .filter((suite) => isolatedSuites.includes(suite))
            .sort((a, b) => startOrder(a) - startOrder(b))
            .map((suite) => ({
                suites: [suite],
                workspace: resolve(import.meta.dirname, suite, 'workspace'),
                settingsPath: resolve(import.meta.dirname, suite, 'settings.ts'),
            })),
    ].map((run, index) => ({
        ...run,
        // A short path, since VS Code's IPC socket is in it, and macOS limits socket paths to 103 characters.
        userDataDir: resolve(testDataPath, 'runs', String(index)),
    }));

    const failures: string[] = [];
    // The output of the runs in progress, which is printed if this process is interrupted.
    const inProgress = new Set<[NodeJS.WritableStream, Buffer][]>();
    const print = (output: [NodeJS.WritableStream, Buffer][]) => {
        for (const [stream, chunk] of output) {
            stream.write(chunk);
        }
    };

    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        process.once(signal, () => {
            // Ctrl+C also signals VS Code, but a CI cancel may signal only this process.
            for (const child of running) {
                stopVSCode(child);
            }

            for (const output of inProgress) {
                print(output);
                process.stderr.write(`Interrupted by ${signal}\n`);
            }
            inProgress.clear();

            // Writes to a pipe can be asynchronous, such as on macOS, so exit once they're done.
            process.stdout.write('', () =>
                process.stderr.write('', () => process.exit(128 + constants.signals[signal]))
            );
        });
    }

    const launch = async (run: (typeof runs)[number]) => {
        // Collect the run's output and print it when the run ends, so parallel runs don't interleave.
        // Also write it to a file as it arrives, which CI uploads, in case this process is killed.
        const output: [NodeJS.WritableStream, Buffer][] = [];
        const outputFile = resolve(run.userDataDir, 'output.log');
        const write = (stream: NodeJS.WritableStream, chunk: Buffer) => {
            output.push([stream, chunk]);
            appendFileSync(outputFile, chunk);
        };

        mkdirSync(run.userDataDir, { recursive: true });
        writeFileSync(outputFile, '');
        inProgress.add(output);
        // Printed now, so the log names the runs in progress even if this process is killed.
        console.log(`Started ${run.suites.join(', ')} in ${run.userDataDir}`);
        write(process.stdout, Buffer.from(`Running ${run.suites.join(', ')}\n`));

        try {
            const runStorage = resolve(run.userDataDir, 'User', 'globalStorage', 'smithy.smithy-vscode-extension');
            mkdirSync(resolve(runStorage, '..'), { recursive: true });
            if (!existsSync(runStorage)) {
                // A junction on Windows, which unlike a symbolic link doesn't need admin rights.
                symlinkSync(extensionStorage, runStorage, 'junction');
            }

            // Load the settings only now, since they may depend on the shared run, such as the language
            // server it downloaded.
            let settings: Record<string, unknown> = {};
            let env = {};

            if (run.settingsPath && existsSync(run.settingsPath)) {
                const { default: getSettings, env: getEnv } = await import(pathToFileURL(run.settingsPath).href);
                settings = await getSettings({ testDataPath, userDataDir: run.userDataDir });
                env = getEnv?.({ testDataPath, userDataDir: run.userDataDir }) ?? {};
            }

            writeFileSync(
                resolve(run.userDataDir, 'User', 'settings.json'),
                JSON.stringify({
                    'chat.disableAIFeatures': true,
                    ...settings,
                })
            );

            const workspaceTrust = settings['security.workspace.trust.enabled'] === true;
            await runVSCodeTests(write, {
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
                    `--user-data-dir=${run.userDataDir}`,
                    `--extensions-dir=${workspaceTrust ? trustExtensionsDir : resolve(testDataPath, 'extensions')}`,
                    ...(workspaceTrust ? [] : ['--disable-workspace-trust']),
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
        } catch (err) {
            write(process.stderr, Buffer.from(`${err}\n`));
            failures.push(`${run.suites.join(', ')}: ${err}`);
        }

        // Skip printing if an interrupt already printed it.
        if (inProgress.delete(output)) {
            print(output);
        }
    };

    // Each run starts VS Code and a language server, so more than 4 at a time only slow each other
    // down. Set TEST_PARALLELISM=1 to run one at a time. Unset or empty uses the default.
    const parallelism = process.env.TEST_PARALLELISM
        ? Number(process.env.TEST_PARALLELISM)
        : Math.min(availableParallelism(), 4);
    if (!Number.isInteger(parallelism) || parallelism < 1) {
        throw new Error(`TEST_PARALLELISM must be a positive integer, not '${process.env.TEST_PARALLELISM}'`);
    }

    await launch(runs[0]);

    const queue = runs.slice(1).values();
    await Promise.all(
        Array.from({ length: parallelism }, async () => {
            for (const run of queue) {
                await launch(run);
            }
        })
    );

    if (failures.length > 0) {
        throw new Error(`${failures.length} of ${runs.length} runs failed:\n${failures.join('\n')}`);
    }
}

// The VS Code processes that runVSCodeTests started and that are still running.
const running = new Set<ChildProcess>();

// Stops VS Code and the processes it started. On Windows, kill() would end only Code.exe.
function stopVSCode(child: ChildProcess): void {
    if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
    } else {
        child.kill('SIGTERM');
    }
}

// Runs VS Code with @vscode/test-electron 3.1.0's runTests arguments, except --disable-workspace-trust,
// which the caller adds unless the run needs workspace trust. Unlike runTests, it passes the output and
// the "Exit code" line to `write`, so they print together.
// TODO: Use runTests once it can keep workspace trust enabled (microsoft/vscode-test#381) and
// print its "Exit code" line to its stdout option.
async function runVSCodeTests(
    write: (stream: NodeJS.WritableStream, chunk: Buffer) => void,
    options: TestOptions
): Promise<void> {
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

    const child = spawn(options.vscodeExecutablePath, args, {
        env: { ...process.env, ...options.extensionTestsEnv },
    });
    running.add(child);
    child.stdout.on('data', (chunk: Buffer) => write(process.stdout, chunk));
    child.stderr.on('data', (chunk: Buffer) => write(process.stderr, chunk));
    const [status, signal] = await once(child, 'exit').finally(() => running.delete(child));

    // Wait for the rest of the output, but not for long, since VS Code's helper processes can keep its
    // pipes open after it exits, such as on Windows.
    await Promise.race([once(child, 'close'), setTimeout(2000)]);
    child.stdout.destroy();
    child.stderr.destroy();

    write(process.stdout, Buffer.from(`Exit code:   ${status ?? signal}\n`));
    if (status !== 0) {
        throw new Error(`VS Code exited with ${status ?? signal}`);
    }
}

go().catch((err) => {
    console.error('Test Failure');
    console.log(err);
    process.exit(1);
});
