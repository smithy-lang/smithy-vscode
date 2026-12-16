// Pins smithy.server.version to a version the extension doesn't support, so activation fails and no
// language server runs.
export default function settings() {
    return { 'smithy.server.version': '0.7.0' };
}
