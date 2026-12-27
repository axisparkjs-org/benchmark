/**
 * What the suites use of `@axisparkjs/grpc`. The first release with this package is not published yet, so it cannot be in
 * package.json: this declaration compiles the suites, `scripts/set-version.mjs` installs the package in the releases that have it, and
 * the runner skips the suites in the others. Delete this file when the package is added to package.json.
 */
declare module '@axisparkjs/grpc' {
    import type { PluginOptions, PluginType } from '@axisparkjs/core';

    export const GrpcPlugin: PluginType;
    export const GrpcPluginOptionsFactory: {
        create(options?: { protos?: { file: string; includeDirs?: string[] }[]; url?: string; health?: boolean }): PluginOptions;
    };
    export function GrpcService(name: string): ClassDecorator;
    export function GrpcMethod(name?: string): MethodDecorator;
    export function GrpcRequest(): ParameterDecorator;
    export function GrpcStream(): ParameterDecorator;
}
