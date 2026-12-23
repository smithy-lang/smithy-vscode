// Pins smithy.server.version to a supported version that was never released, so its download fails
// and activation fails.
export default function settings() {
    return { 'smithy.server.version': '0.8.99' };
}
