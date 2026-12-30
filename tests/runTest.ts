import * as assert from 'node:assert';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import {
    createWriteStream,
    existsSync,
    globSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { availableParallelism, freemem, totalmem } from 'node:os';
import { delimiter, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { finished } from 'node:stream/promises';
import { suite, test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';

import {
    downloadAndUnzipVSCode,
    resolveCliArgsFromVSCodeExecutablePath,
    runTests,
    type TestOptions,
} from '@vscode/test-electron';

// Each directory under tests/ with a workspace is a suite, which runs the *.test.ts files in its
// directory against tests/<suite>/workspace. A suite can also have a settings.ts, whose default
// export returns user settings for its run, and whose optional `env` export returns environment
// variables for its extension host. To save starting VS Code and the language server for
// every suite, suites share one VS Code instance, opened on a multi-root workspace with each suite's
// workspace as a folder.
const allSuites = readdirSync(import.meta.dirname)
    .filter((name) => existsSync(resolve(import.meta.dirname, name, 'workspace')))
    .sort();

// Suites named on the command line, such as `npm run test-extension -- formatter java-home`, or every
// suite if none are named.
const selectedSuites = process.argv.slice(2);
const suites = selectedSuites.length > 0 ? allSuites.filter((suite) => selectedSuites.includes(suite)) : allSuites;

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
    const unknownSuites = selectedSuites.filter((suite) => !allSuites.includes(suite));
    if (unknownSuites.length > 0) {
        throw new Error(`Unknown test suites: ${unknownSuites.join(', ')}. Suites are: ${allSuites.join(', ')}`);
    }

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

    // The shared run downloads the language server, which some isolated suites copy. If only isolated
    // suites are selected and it isn't installed yet, also run formatter, which has no Maven dependencies.
    const installRoot = resolve(extensionStorage, 'language-server');
    const installed = existsSync(installRoot) && readdirSync(installRoot).some((name) => /^\d+\.\d+\.\d+$/.test(name));
    if (sharedSuites.length === 0 && !installed) {
        console.log('Also running formatter, which downloads the language server');
        sharedSuites.push('formatter');
    }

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

    // Set by the first Ctrl+C, which runTests also handles by stopping VS Code, so no new runs start.
    // Listening also stops runTests from exiting this process before the other runs end. VS Code can
    // exit with 0 when stopped, so set the exit code here.
    let interrupted = false;
    process.on('SIGINT', () => {
        interrupted = true;
        process.exitCode = 130;
    });

    // Log when each run starts and ends, and the runner's memory while they run, to a file CI uploads,
    // so a failed run's logs can be matched with what else was running and how much memory was left.
    mkdirSync(resolve(testDataPath, 'runs'), { recursive: true });
    const resources = createWriteStream(resolve(testDataPath, 'runs', 'resources.log'));
    const logResources = (message: string) => resources.write(`${new Date().toISOString()} ${message}\n`);
    let running = 0;

    const launch = async (t: TestContext, run: (typeof runs)[number]) => {
        if (interrupted) {
            t.skip('interrupted');
            return;
        }

        // Write the run's output to a file, which CI uploads, and print it when the run ends, so
        // parallel runs don't interleave.
        mkdirSync(run.userDataDir, { recursive: true });
        const outputFile = resolve(run.userDataDir, 'output.log');
        const output = createWriteStream(outputFile);
        // Printed now, so the log names the runs in progress even if this process is killed.
        console.log(`Started ${t.name} in ${run.userDataDir}`);
        logResources(`Started ${t.name} in ${run.userDataDir}, ${++running} running`);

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
                env = (await getEnv?.({ testDataPath, userDataDir: run.userDataDir })) ?? {};
            }

            writeFileSync(
                resolve(run.userDataDir, 'User', 'settings.json'),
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
                    USER_DATA_DIR: run.userDataDir,
                    SUITE_DIRS: run.suites.map((suite) => resolve(import.meta.dirname, suite)).join(delimiter),
                },
                launchArgs: [
                    run.workspace,
                    // xvfb has no GPU, so Chromium otherwise logs GPU process init errors.
                    '--disable-gpu',
                    `--builtin-extensions-dir=${builtinExtensionsDir}`,
                    `--user-data-dir=${run.userDataDir}`,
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
                stdout: output,
                stderr: output,
            });

            const exthostLog = globSync('logs/*/window1/exthost/exthost.log', { cwd: run.userDataDir }).sort().at(-1);
            if (exthostLog) {
                const log = readFileSync(resolve(run.userDataDir, exthostLog), 'utf-8');
                // Scope to deactivate() so unrelated client errors such as doInitialize() aren't flagged.
                for (const entry of log.split(/(?=^\d{4}-)/m)) {
                    if (entry.includes('[as deactivate]')) {
                        assert.doesNotMatch(entry, /Client is not running and can't be stopped/);
                    }
                }
            }
        } finally {
            logResources(`Ended ${t.name}, ${--running} running`);
            output.end();
            await finished(output);
            process.stdout.write(readFileSync(outputFile));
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

    logResources(
        `Parallelism ${parallelism}, ${availableParallelism()} CPUs, ${toMB(totalmem())} MB total physical memory`
    );
    // Available memory on Linux and Windows. On macOS, only free pages, without the inactive pages the
    // system can reclaim.
    const logMemory = () => logResources(`${toMB(freemem())} MB free physical memory`);
    logMemory();
    const sampler = setInterval(logMemory, MEMORY_SAMPLE_INTERVAL_MS);

    // On Windows, the JVM fails to start once committed memory reaches the commit limit (physical
    // memory plus the page file), even with physical memory available.
    let commitCounters: ChildProcessWithoutNullStreams | undefined;
    if (process.platform === 'win32') {
        const interval = String(MEMORY_SAMPLE_INTERVAL_MS / 1000);
        commitCounters = spawn('typeperf', ['\\Memory\\Committed Bytes', '\\Memory\\Commit Limit', '-si', interval]);
        commitCounters.on('error', (err) => logResources(`typeperf failed: ${err.message}`));

        // typeperf ends a row only when it writes the next one, so each row is logged one interval
        // late. Match rows against Started/Ended lines by the timestamp quoted in the row.
        createInterface({ input: commitCounters.stdout }).on('line', (line) => {
            if (line.trim()) {
                logResources(`typeperf ${line}`);
            }
        });
    }

    const [sharedRun, ...isolatedRuns] = runs;
    // Skipped when only isolated suites are selected and the language server is installed.
    if (sharedRun.suites.length > 0) {
        await test(sharedRun.suites.join(', '), (t) => launch(t, sharedRun));
    }

    await suite('isolated suites', { concurrency: parallelism }, () => {
        for (const run of isolatedRuns) {
            test(run.suites.join(', '), (t) => launch(t, run));
        }
    });

    clearInterval(sampler);
    commitCounters?.kill();
    resources.end();
    await finished(resources);
}

const MEMORY_SAMPLE_INTERVAL_MS = 5_000;

const toMB = (bytes: number) => Math.round(bytes / 1024 / 1024);

// Runs VS Code with @vscode/test-electron 3.1.0's runTests arguments, except --disable-workspace-trust.
// Unlike runTests, it doesn't stop VS Code on Ctrl+C, which the terminal also sends to VS Code.
// TODO: Use runTests once it can keep workspace trust enabled (microsoft/vscode-test#381).
async function runTestsWithWorkspaceTrust(options: TestOptions): Promise<void> {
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
    child.stdout.pipe(options.stdout ?? process.stdout, { end: false });
    child.stderr.pipe(options.stderr ?? process.stderr, { end: false });
    // Like runTests, end at whichever comes first, since VS Code's helper processes can keep its pipes
    // open after it exits, such as on Windows.
    const [status, signal] = await Promise.race([once(child, 'exit'), once(child, 'close')]);
    child.stdout.destroy();
    child.stderr.destroy();

    (options.stdout ?? process.stdout).write(`Exit code:   ${status ?? signal}\n`);
    if (status !== 0) {
        throw new Error(`VS Code exited with ${status ?? signal}`);
    }
}

go().catch((err: unknown) => {
    console.error('Test Failure');
    console.log(err);
    process.exit(1);
});
