import { spawn } from 'node:child_process';

// Runs the language server launch script passed as the first argument, and passes LSP messages between it
// and the client. Kills the server when a Run Selector or JAR file contents request arrives, so the client
// gets no response, and exits when the server does, as the launch script would. A Run Selector request
// for the NoResponse shape gets no response either, but the server keeps running, and the proxy logs it
// to stderr, which the client shows in the Smithy output channel.
const launchScript = process.argv[2];
const server =
    process.platform === 'win32'
        ? spawn(`"${launchScript}"`, { shell: true, stdio: ['pipe', 'pipe', 'inherit'] })
        : spawn(launchScript, { stdio: ['pipe', 'pipe', 'inherit'] });
server.stdout.pipe(process.stdout);

process.stdin.on('data', (chunk: Buffer) => {
    const messages = chunk.toString();
    if (messages.includes('NoResponse')) {
        process.stderr.write('Test proxy received a NoResponse request\n');
        return;
    }

    if (/"method":\s*"smithy\/(selectorCommand|jarFileContents)"/.test(messages)) {
        server.kill('SIGKILL');
    } else {
        server.stdin.write(chunk);
    }
});
process.stdin.on('end', () => server.stdin.end());
server.on('exit', () => process.exit(1));
