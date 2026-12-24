import * as assert from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { suite, test } from 'node:test';

import {
    downloadedServerCommand,
    executableCommand,
    findExecutableProblem,
    javaExecutablePath,
    launchOf,
    restartVersion,
    watchStartupOutput,
    type Environment,
} from './server.ts';

type Entry = 'executable' | 'file' | 'directory';

// An environment on `platform` whose file system has only `entries`.
function environment(platform: NodeJS.Platform, PATH: string, entries: Record<string, Entry> = {}): Environment {
    const entry = (path: string) => (Object.hasOwn(entries, path) ? entries[path] : undefined);
    return {
        platform,
        PATH,
        exists: (path) => entry(path) !== undefined,
        isFile: (path) => entry(path) === 'file' || entry(path) === 'executable',
        isDirectory: (path) => entry(path) === 'directory',
        isExecutable: (path) => entry(path) === 'executable',
    };
}

suite('executableCommand', () => {
    test('Should run the executable as given', () => {
        assert.deepEqual(executableCommand('/opt/lsp/bin/smithy-language-server', environment('linux', '/usr/bin')), {
            command: '/opt/lsp/bin/smithy-language-server',
        });
        assert.deepEqual(executableCommand('smithy-language-server.exe', environment('win32', 'C:\\bin')), {
            command: 'smithy-language-server.exe',
        });
    });

    test('Should quote a batch file path and run it through a shell on Windows', () => {
        assert.deepEqual(executableCommand('C:\\Program Files\\lsp\\server.BAT', environment('win32', 'C:\\bin')), {
            command: '"C:\\Program Files\\lsp\\server.BAT"',
            options: { shell: true },
        });
    });

    test('Should run the full path of a batch file name only if it is on PATH on Windows', () => {
        const env = environment('win32', 'C:\\first;C:\\Program Files\\lsp', {
            'C:\\Program Files\\lsp\\server.cmd': 'executable',
        });

        assert.deepEqual(executableCommand('server.cmd', env), {
            command: '"C:\\Program Files\\lsp\\server.cmd"',
            options: { shell: true },
        });
        assert.deepEqual(executableCommand('other.cmd', env), {
            command: '"other.cmd"',
            options: { shell: true },
        });
    });

    test('Should find a batch file name in a quoted PATH entry on Windows', () => {
        const env = environment('win32', 'C:\\first;"C:\\Program Files\\lsp"', {
            'C:\\Program Files\\lsp\\server.cmd': 'executable',
        });

        assert.deepEqual(executableCommand('server.cmd', env), {
            command: '"C:\\Program Files\\lsp\\server.cmd"',
            options: { shell: true },
        });
    });
});

suite('findExecutableProblem', () => {
    const linux = (entries: Record<string, Entry>) => environment('linux', '/usr/bin:/opt/lsp/bin', entries);
    const windows = (entries: Record<string, Entry>, PATH = 'C:\\Windows;C:\\tools') =>
        environment('win32', PATH, entries);

    test('Should accept an executable path, resolved from the working directory', () => {
        const env = linux({ '/opt/lsp/bin/lsp': 'executable', '/work/bin/lsp': 'executable' });

        assert.equal(findExecutableProblem('/opt/lsp/bin/lsp', '/work', env), undefined);
        assert.equal(findExecutableProblem('bin/lsp', '/work', env), undefined);
    });

    test('Should explain why a path is not an executable file', () => {
        const env = linux({ '/opt/lsp': 'directory', '/opt/lsp/README': 'file' });

        assert.equal(findExecutableProblem('/opt/lsp', '/work', env), 'is a directory');
        assert.equal(findExecutableProblem('/opt/lsp/README', '/work', env), "isn't executable");
        assert.equal(findExecutableProblem('/opt/lsp/missing', '/work', env), "doesn't exist");
    });

    test('Should look for a name on PATH, and not in the working directory', () => {
        assert.equal(findExecutableProblem('lsp', '/work', linux({ '/opt/lsp/bin/lsp': 'executable' })), undefined);
        assert.equal(findExecutableProblem('lsp', '/work', linux({ '/opt/lsp/bin/lsp': 'file' })), "isn't executable");
        assert.equal(findExecutableProblem('lsp', '/work', linux({ '/work/lsp': 'executable' })), "isn't on PATH");
    });

    test('Should try .com and .exe for a name or path without an extension on Windows', () => {
        assert.equal(
            findExecutableProblem('lsp', 'C:\\work', windows({ 'C:\\tools\\lsp.exe': 'executable' })),
            undefined
        );
        assert.equal(
            findExecutableProblem('lsp', 'C:\\work', windows({ 'C:\\tools\\lsp.com': 'executable' })),
            undefined
        );
        assert.equal(
            findExecutableProblem('C:\\lsp\\lsp', 'C:\\work', windows({ 'C:\\lsp\\lsp.exe': 'executable' })),
            undefined
        );
    });

    test('Should run a name with another extension only as given on Windows', () => {
        const env = windows({ 'C:\\tools\\lsp.bat': 'executable' });

        assert.equal(findExecutableProblem('lsp.bat', 'C:\\work', env), undefined);
        assert.equal(findExecutableProblem('lsp', 'C:\\work', env), "isn't on PATH");
    });

    test('Should look for a name in the working directory on Windows', () => {
        assert.equal(
            findExecutableProblem('lsp.exe', 'C:\\work', windows({ 'C:\\work\\lsp.exe': 'executable' })),
            undefined
        );
    });

    test('Should strip quotes from PATH entries on Windows', () => {
        const env = windows(
            { 'C:\\Program Files\\lsp\\lsp.exe': 'executable' },
            'C:\\Windows;"C:\\Program Files\\lsp"'
        );

        assert.equal(findExecutableProblem('lsp', 'C:\\work', env), undefined);
    });
});

suite('javaExecutablePath', () => {
    test('Should name bin/java under the Java home', () => {
        assert.equal(javaExecutablePath('/opt/jdk', 'linux'), '/opt/jdk/bin/java');
        assert.equal(javaExecutablePath('C:\\jdk', 'win32'), 'C:\\jdk\\bin\\java.exe');
    });
});

suite('downloadedServerCommand', () => {
    const installedOnLinux = {
        launchScript: '/storage/0.9.0/bin/smithy-language-server',
        classpath: '/storage/0.9.0/lib/*',
    };
    const installedOnWindows = {
        launchScript: 'C:\\Users\\Jane Doe\\storage\\0.9.0\\bin\\smithy-language-server.bat',
        classpath: 'C:\\Users\\Jane Doe\\storage\\0.9.0\\lib\\*',
    };

    test('Should run the launch script', () => {
        assert.deepEqual(downloadedServerCommand(installedOnLinux, undefined, 'linux'), {
            command: '/storage/0.9.0/bin/smithy-language-server',
        });
    });

    test('Should quote the launch script and run it through a shell on Windows', () => {
        assert.deepEqual(downloadedServerCommand(installedOnWindows, undefined, 'win32'), {
            command: '"C:\\Users\\Jane Doe\\storage\\0.9.0\\bin\\smithy-language-server.bat"',
            options: { shell: true },
        });
    });

    test("Should run the server's main class with the Java executable", () => {
        assert.deepEqual(downloadedServerCommand(installedOnWindows, 'C:\\jdk\\bin\\java.exe', 'win32'), {
            command: 'C:\\jdk\\bin\\java.exe',
            args: ['-cp', installedOnWindows.classpath, 'software.amazon.smithy.lsp.Main'],
        });
    });
});

suite('launchOf', () => {
    const java = {
        command: '/opt/jdk/bin/java',
        args: ['-cp', '/storage/0.9.0/lib/*', 'software.amazon.smithy.lsp.Main'],
    };
    const options = { 'diagnostics.minimumSeverity': 'WARNING' };

    test('Should be the same for the same command, args, and initialization options in new objects', () => {
        assert.equal(launchOf({ ...java, args: [...java.args] }, { ...options }), launchOf(java, options));
    });

    test('Should differ when the initialization options differ', () => {
        assert.notEqual(launchOf(java, { 'diagnostics.minimumSeverity': 'ERROR' }), launchOf(java, options));
    });
});

suite('restartVersion', () => {
    test('Should use the configured version when smithy.server.version changed', () => {
        assert.equal(restartVersion(['smithy.server.version'], 'latest.release', '0.9.0'), 'latest.release');
    });

    test("Should keep the running server's version when other settings changed", () => {
        assert.equal(restartVersion(['smithy.server.javaHome'], 'latest.release', '0.9.0'), '0.9.0');
    });

    test("Should use the configured version when the running server's version is unknown", () => {
        assert.equal(restartVersion(['smithy.server.executable'], 'latest.release', undefined), 'latest.release');
    });
});

suite('watchStartupOutput', () => {
    // Runs `script` with Node and watches it, calling the returned stop function right away if `stop` is
    // set. Resolves with the onExit calls once the process closes.
    async function watch(script: string, stop = false): Promise<string[]> {
        const messages: string[] = [];
        const serverProcess = spawn(process.execPath, ['-e', script]);
        const stopWatching = watchStartupOutput(serverProcess, (message) => messages.push(message));
        if (stop) {
            stopWatching();
        }

        await once(serverProcess, 'close');
        return messages;
    }

    test('Should report the exit code and stdout when the server exits', async () => {
        const script =
            "console.log('ERROR: The directory does not contain a valid Java runtime.'); process.exitCode = 1";
        assert.deepEqual(await watch(script), [
            'smithy-language-server exited with code 1 while starting. Output: ERROR: The directory does not contain a valid Java runtime.',
        ]);
    });

    test('Should leave out the output when stdout is empty', async () => {
        assert.deepEqual(await watch('process.exitCode = 1'), [
            'smithy-language-server exited with code 1 while starting.',
        ]);
    });

    test('Should report only the first 4 KB of stdout', async () => {
        assert.deepEqual(await watch("process.stdout.write('x'.repeat(10000))"), [
            `smithy-language-server exited with code 0 while starting. Output: ${'x'.repeat(4096)}`,
        ]);
    });

    test('Should not report the exit once stopped', async () => {
        assert.deepEqual(await watch("console.log('started'); process.exitCode = 1", true), []);
    });
});
