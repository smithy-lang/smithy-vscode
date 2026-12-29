import * as assert from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { suite, test } from 'node:test';

import {
    clearPidOnExit,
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
function environment(
    platform: NodeJS.Platform,
    PATH: string,
    entries: Record<string, Entry> = {},
    PATHEXT?: string
): Environment {
    const entry = (path: string) => (Object.hasOwn(entries, path) ? entries[path] : undefined);
    return {
        platform,
        PATH,
        PATHEXT,
        exists: (path) => entry(path) !== undefined,
        isFile: (path) => entry(path) === 'file' || entry(path) === 'executable',
        isDirectory: (path) => entry(path) === 'directory',
        isExecutable: (path) => entry(path) === 'executable',
    };
}

suite('executableCommand', () => {
    test('Should run the executable as given', () => {
        assert.deepEqual(
            executableCommand('/opt/lsp/bin/smithy-language-server', '/work', environment('linux', '/usr/bin')),
            {
                command: '/opt/lsp/bin/smithy-language-server',
            }
        );
        assert.deepEqual(executableCommand('smithy-language-server.exe', 'C:\\work', environment('win32', 'C:\\bin')), {
            command: 'smithy-language-server.exe',
        });
    });

    test('Should quote a batch file path and run it through a shell on Windows', () => {
        assert.deepEqual(
            executableCommand('C:\\Program Files\\lsp\\server.BAT', 'C:\\work', environment('win32', 'C:\\bin')),
            {
                command: '"C:\\Program Files\\lsp\\server.BAT"',
                options: { shell: true },
            }
        );
    });

    test('Should run the full path of a batch file name only if it is found on Windows', () => {
        const env = environment('win32', 'C:\\first;C:\\Program Files\\lsp', {
            'C:\\Program Files\\lsp\\server.cmd': 'executable',
        });

        assert.deepEqual(executableCommand('server.cmd', 'C:\\work', env), {
            command: '"C:\\Program Files\\lsp\\server.cmd"',
            options: { shell: true },
        });
        assert.deepEqual(executableCommand('other.cmd', 'C:\\work', env), {
            command: '"other.cmd"',
            options: { shell: true },
        });
    });

    test('Should run the full path of a batch file name in the working directory on Windows', () => {
        const env = environment('win32', 'C:\\tools', { 'C:\\work\\server.cmd': 'executable' });

        assert.deepEqual(executableCommand('server.cmd', 'C:\\work', env), {
            command: '"C:\\work\\server.cmd"',
            options: { shell: true },
        });
    });

    test('Should find a batch file name in the working directory before PATH on Windows', () => {
        const env = environment('win32', 'C:\\tools', {
            'C:\\work\\server.cmd': 'executable',
            'C:\\tools\\server.cmd': 'executable',
        });

        assert.deepEqual(executableCommand('server.cmd', 'C:\\work', env), {
            command: '"C:\\work\\server.cmd"',
            options: { shell: true },
        });
    });

    test('Should skip a directory named like a batch file name on PATH on Windows', () => {
        const env = environment('win32', 'C:\\first;C:\\second', {
            'C:\\first\\server.cmd': 'directory',
            'C:\\second\\server.cmd': 'executable',
        });

        assert.deepEqual(executableCommand('server.cmd', 'C:\\work', env), {
            command: '"C:\\second\\server.cmd"',
            options: { shell: true },
        });
    });

    test('Should find a batch file name in a quoted PATH entry on Windows', () => {
        const env = environment('win32', 'C:\\first;"C:\\Program Files\\lsp"', {
            'C:\\Program Files\\lsp\\server.cmd': 'executable',
        });

        assert.deepEqual(executableCommand('server.cmd', 'C:\\work', env), {
            command: '"C:\\Program Files\\lsp\\server.cmd"',
            options: { shell: true },
        });
    });

    test('Should run the full path of a batch file for a name without an extension on Windows', () => {
        // Like the bin directory of a release zip, which also has the launch script for macOS and Linux.
        const env = environment('win32', 'C:\\first;"C:\\Program Files\\lsp\\bin"', {
            'C:\\Program Files\\lsp\\bin\\smithy-language-server': 'executable',
            'C:\\Program Files\\lsp\\bin\\smithy-language-server.bat': 'executable',
            'C:\\Program Files\\lsp\\bin\\server.cmd': 'executable',
        });

        assert.deepEqual(executableCommand('smithy-language-server', 'C:\\work', env), {
            command: '"C:\\Program Files\\lsp\\bin\\smithy-language-server.bat"',
            options: { shell: true },
        });
        assert.deepEqual(executableCommand('server', 'C:\\work', env), {
            command: '"C:\\Program Files\\lsp\\bin\\server.cmd"',
            options: { shell: true },
        });
        assert.deepEqual(executableCommand('other', 'C:\\work', env), { command: 'other' });
    });

    test('Should find a batch file in the working directory before PATH for a name without an extension on Windows', () => {
        const env = environment('win32', 'C:\\tools', {
            'C:\\work\\server.bat': 'executable',
            'C:\\tools\\server.bat': 'executable',
        });

        assert.deepEqual(executableCommand('server', 'C:\\work', env), {
            command: '"C:\\work\\server.bat"',
            options: { shell: true },
        });
    });

    test('Should add the batch file extension to a path without an extension on Windows', () => {
        const env = environment('win32', 'C:\\tools', {
            'C:\\lsp\\bin\\server.bat': 'executable',
            'C:\\work\\bin\\server.cmd': 'executable',
        });

        assert.deepEqual(executableCommand('C:\\lsp\\bin\\server', 'C:\\work', env), {
            command: '"C:\\lsp\\bin\\server.bat"',
            options: { shell: true },
        });
        assert.deepEqual(executableCommand('bin\\server', 'C:\\work', env), {
            command: '"C:\\work\\bin\\server.cmd"',
            options: { shell: true },
        });
    });

    test('Should try extensions in PATHEXT order for a name without an extension on Windows', () => {
        const entries: Record<string, Entry> = {
            'C:\\tools\\server.exe': 'executable',
            'C:\\tools\\server.bat': 'executable',
        };

        assert.deepEqual(executableCommand('server', 'C:\\work', environment('win32', 'C:\\tools', entries)), {
            command: 'server',
        });
        assert.deepEqual(
            executableCommand('server', 'C:\\work', environment('win32', 'C:\\tools', entries, '.BAT;.EXE')),
            { command: '"C:\\tools\\server.bat"', options: { shell: true } }
        );
    });

    test('Should find a PATHEXT match on PATH before .com and .exe files that PATHEXT omits on Windows', () => {
        const env = environment(
            'win32',
            'C:\\b;C:\\a',
            { 'C:\\b\\server.exe': 'executable', 'C:\\a\\server.cmd': 'executable' },
            '.CMD'
        );

        assert.deepEqual(executableCommand('server', 'C:\\work', env), {
            command: '"C:\\a\\server.cmd"',
            options: { shell: true },
        });
    });

    test('Should skip PATHEXT extensions other than .com, .exe, .bat and .cmd on Windows', () => {
        // The default PATHEXT.
        const PATHEXT = '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC';
        const env = environment(
            'win32',
            'C:\\first;C:\\second',
            { 'C:\\first\\lsp.js': 'file', 'C:\\second\\lsp.bat': 'executable' },
            PATHEXT
        );

        assert.deepEqual(executableCommand('lsp', 'C:\\work', env), {
            command: '"C:\\second\\lsp.bat"',
            options: { shell: true },
        });
    });

    test('Should run a name with an extension as given on Windows', () => {
        const env = environment('win32', 'C:\\tools', {
            'C:\\tools\\server.cmd': 'executable',
            'C:\\tools\\server.cmd.bat': 'executable',
        });

        assert.deepEqual(executableCommand('server.cmd', 'C:\\work', env), {
            command: '"C:\\tools\\server.cmd"',
            options: { shell: true },
        });
    });

    test('Should run the full path of a batch file for a name with a dot on Windows', () => {
        const env = environment('win32', 'C:\\first;"C:\\Program Files\\lsp\\bin"', {
            'C:\\Program Files\\lsp\\bin\\smithy-language-server-0.11.0.bat': 'executable',
            'C:\\Program Files\\lsp\\bin\\server-0.11.0.cmd': 'executable',
            'C:\\work\\local-0.11.0.bat': 'executable',
        });

        assert.deepEqual(executableCommand('smithy-language-server-0.11.0', 'C:\\work', env), {
            command: '"C:\\Program Files\\lsp\\bin\\smithy-language-server-0.11.0.bat"',
            options: { shell: true },
        });
        assert.deepEqual(executableCommand('server-0.11.0', 'C:\\work', env), {
            command: '"C:\\Program Files\\lsp\\bin\\server-0.11.0.cmd"',
            options: { shell: true },
        });
        assert.deepEqual(executableCommand('local-0.11.0', 'C:\\work', env), {
            command: '"C:\\work\\local-0.11.0.bat"',
            options: { shell: true },
        });
    });

    test('Should add the batch file extension to a path with a dot on Windows', () => {
        const env = environment('win32', 'C:\\tools', {
            'C:\\lsp-0.11.0\\bin\\server-0.11.0.bat': 'executable',
            'C:\\work\\bin\\server-0.11.0.cmd': 'executable',
        });

        assert.deepEqual(executableCommand('C:\\lsp-0.11.0\\bin\\server-0.11.0', 'C:\\work', env), {
            command: '"C:\\lsp-0.11.0\\bin\\server-0.11.0.bat"',
            options: { shell: true },
        });
        assert.deepEqual(executableCommand('bin\\server-0.11.0', 'C:\\work', env), {
            command: '"C:\\work\\bin\\server-0.11.0.cmd"',
            options: { shell: true },
        });
    });

    test('Should run a batch file for a name with a dot in a directory before the name as given on Windows', () => {
        const env = environment('win32', 'C:\\first;C:\\second', {
            'C:\\first\\server-0.11.0.bat': 'executable',
            'C:\\second\\server-0.11.0': 'executable',
        });

        assert.deepEqual(executableCommand('server-0.11.0', 'C:\\work', env), {
            command: '"C:\\first\\server-0.11.0.bat"',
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

    test('Should try .com, .exe, .bat and .cmd for a name or path without an extension on Windows', () => {
        assert.equal(
            findExecutableProblem('lsp', 'C:\\work', windows({ 'C:\\tools\\lsp.bat': 'executable' })),
            undefined
        );
        assert.equal(
            findExecutableProblem('lsp', 'C:\\work', windows({ 'C:\\tools\\lsp.cmd': 'executable' })),
            undefined
        );
        assert.equal(
            findExecutableProblem('C:\\lsp\\lsp', 'C:\\work', windows({ 'C:\\lsp\\lsp.bat': 'executable' })),
            undefined
        );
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

    test('Should try .bat and .cmd for a name or path with a dot on Windows', () => {
        assert.equal(
            findExecutableProblem('lsp-0.11.0', 'C:\\work', windows({ 'C:\\tools\\lsp-0.11.0.bat': 'executable' })),
            undefined
        );
        assert.equal(
            findExecutableProblem('lsp-0.11.0', 'C:\\work', windows({ 'C:\\tools\\lsp-0.11.0.cmd': 'executable' })),
            undefined
        );
        assert.equal(
            findExecutableProblem(
                'C:\\lsp\\lsp-0.11.0',
                'C:\\work',
                windows({ 'C:\\lsp\\lsp-0.11.0.bat': 'executable' })
            ),
            undefined
        );
    });

    test('Should run a name with another extension only as given on Windows', () => {
        const env = windows({ 'C:\\tools\\lsp.ps1': 'executable', 'C:\\tools\\lsp': 'executable' });

        assert.equal(findExecutableProblem('lsp.ps1', 'C:\\work', env), undefined);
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

suite('clearPidOnExit', () => {
    test('Should clear the pid once the server exits', async () => {
        const serverProcess = spawn(process.execPath, ['-e', '']);
        clearPidOnExit(serverProcess);

        await once(serverProcess, 'exit');
        assert.equal(serverProcess.pid, undefined);
    });

    test('Should keep the pid while the server runs', async (t) => {
        const serverProcess = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
        t.after(() => serverProcess.kill());
        clearPidOnExit(serverProcess);

        await once(serverProcess, 'spawn');
        assert.equal(typeof serverProcess.pid, 'number');
    });
});
