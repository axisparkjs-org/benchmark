import { execute, parse, type DocumentNode, type ExecutionResult, type GraphQLSchema } from 'graphql';
import { GRAPHQL_SCHEMA, GraphQLOperationFactory, GraphQLPlugin, GraphQLPluginOptionsFactory } from '@axisparkjs/graphql';
import { createApp, newerPlugin } from '../../fixtures/app';
import { expectData, QUERIES, rawSchema, SDL, USER_COUNT } from '../../fixtures/graphql-api';
import { defineSuite } from '../../runner/define-suite';

const DOCUMENTS = { root: parse(QUERIES.root), nested: parse(QUERIES.nested) };

interface Ctx {
    app: { destroy(): Promise<void> };
    schema: GraphQLSchema;
    operations: GraphQLOperationFactory;
    raw: GraphQLSchema;
}

/** Executes a document like the HTTP server does: one operation state, with its scoped container, per operation. */
async function run(ctx: Ctx, document: DocumentNode): Promise<ExecutionResult> {
    const contextValue = ctx.operations.create({ headers: {}, remoteAddress: '127.0.0.1' }, new AbortController().signal);
    return execute({ schema: ctx.schema, document, contextValue });
}

export default defineSuite<Ctx>({
    package: '@axisparkjs/graphql',
    id: 'graphql.execute',
    version: 1,
    tier: 'micro',
    description: `Executes an operation with graphql-js without network: one root field, and one root field with ${USER_COUNT} @ResolveField() calls.`,
    baseline: { root: 'raw-root', nested: 'raw-nested' },
    setup: async () => {
        // init() loads the schema and sets the resolvers; the server only starts with run().
        const app = createApp({ plugins: [newerPlugin(GraphQLPlugin, GraphQLPluginOptionsFactory.create({ schema: SDL }))] });
        await app.init();
        const ctx = {
            app,
            schema: (await app.get(GRAPHQL_SCHEMA)) as GraphQLSchema,
            operations: (await app.get(GraphQLOperationFactory)) as GraphQLOperationFactory,
            raw: rawSchema()
        };
        for (const name of ['root', 'nested'] as const) {
            expectData(name, await run(ctx, DOCUMENTS[name]));
            expectData(name, await execute({ schema: ctx.raw, document: DOCUMENTS[name] }));
        }
        return ctx;
    },
    tasks: {
        root: (ctx) => run(ctx, DOCUMENTS.root),
        nested: (ctx) => run(ctx, DOCUMENTS.nested),
        'raw-root': (ctx) => execute({ schema: ctx.raw, document: DOCUMENTS.root }),
        'raw-nested': (ctx) => execute({ schema: ctx.raw, document: DOCUMENTS.nested })
    },
    teardown: async (ctx) => {
        await ctx.app.destroy();
    }
});
