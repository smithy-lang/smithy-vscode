import { suite, test } from 'node:test';
import * as assert from 'assert';
import { downloadedServerCommand, executableCommand, javaExecutablePath, type Environment } from './server.ts';

// An environment on `platform` whose only files are `files`.
function environment(platform: NodeJS.Platform, PATH: string, files: string[] = []): Environment {
    return { platform, PATH, exists: (path) => files.includes(path) };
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
        const env = environment('win32', 'C:\\first;C:\\Program Files\\lsp', ['C:\\Program Files\\lsp\\server.cmd']);

        assert.deepEqual(executableCommand('server.cmd', env), {
            command: '"C:\\Program Files\\lsp\\server.cmd"',
            options: { shell: true },
        });
        assert.deepEqual(executableCommand('other.cmd', env), {
            command: '"other.cmd"',
            options: { shell: true },
        });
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
