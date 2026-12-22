import { resolve } from 'node:path';

// Points smithy.server.executable at a file that doesn't exist.
export default function settings({ testDataPath }: { testDataPath: string }) {
    return { 'smithy.server.executable': resolve(testDataPath, 'server-executable-missing') };
}
