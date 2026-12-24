// Pins smithy.server.version to a version that was never released, and is well above the minimum, so
// the extension tries to download it and activation fails.
export default function settings() {
    return { 'smithy.server.version': '0.99.0' };
}
