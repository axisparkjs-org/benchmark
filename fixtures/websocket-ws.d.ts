/**
 * What the suite uses of `@axisparkjs/websocket-ws`. The first release with this package is not published yet, so it cannot be in
 * package.json: this declaration compiles the suite, `scripts/set-version.mjs` installs the package in the releases that have it, and
 * the runner skips the suite in the others. Delete this file when the package is added to package.json.
 */
declare module '@axisparkjs/websocket-ws' {
    import type { WebSocketPluginOptions } from '@axisparkjs/websocket';

    export const WsWebSocketPluginOptionsFactory: {
        create(options?: { path?: string; port?: number; useHttpPluginServer?: boolean }): WebSocketPluginOptions;
    };
}
