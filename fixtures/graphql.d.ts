/**
 * What the suites use of `@axisparkjs/graphql`. The first release with this package is not published yet, so it cannot be in
 * package.json: this declaration compiles the suites, `scripts/set-version.mjs` installs the package in the releases that have it, and
 * the runner skips the suites in the others. Delete this file when the package is added to package.json.
 */
declare module '@axisparkjs/graphql' {
    import type { PluginOptions, PluginType } from '@axisparkjs/core';
    import type { InjectionToken, ScopedContainer } from '@axisparkjs/di';

    export interface GraphQLOperationState {
        request: { headers: Record<string, string | string[] | undefined>; remoteAddress: string | undefined };
        scopedContainer: ScopedContainer;
        signal: AbortSignal;
    }

    export const GraphQLPlugin: PluginType;
    export const GraphQLPluginOptionsFactory: {
        create(options?: { schema?: string | string[]; path?: string; port?: number; useHttpPluginServer?: boolean }): PluginOptions;
    };
    export const GRAPHQL_SCHEMA: InjectionToken;
    export class GraphQLOperationFactory {
        create(request: GraphQLOperationState['request'], signal: AbortSignal): GraphQLOperationState;
    }
    export function GraphQLResolver(type?: string): ClassDecorator;
    export function Query(name?: string): MethodDecorator;
    export function Subscription(name?: string): MethodDecorator;
    export function ResolveField(name?: string): MethodDecorator;
    export function Args(name?: string): ParameterDecorator;
    export function Parent(): ParameterDecorator;
}
