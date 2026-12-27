import http, { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { createHandler } from 'graphql-http/lib/use/http';
import { createClient, type Client as WsClient } from 'graphql-ws';
import { useServer } from 'graphql-ws/use/ws';
import { WebSocket, WebSocketServer } from 'ws';
import { GraphQLPlugin, GraphQLPluginOptionsFactory } from '@axisparkjs/graphql';
import { createApp, newerPlugin } from '../../fixtures/app';
import { expectData, QUERIES, rawSchema, SDL, USER_COUNT } from '../../fixtures/graphql-api';
import { freePort } from '../../fixtures/ports';
import { defineSuite } from '../../runner/define-suite';

const PATH = '/graphql';

/**
 * Sends the operations one after another over one keep-alive connection, with `node:http` (the global `fetch` adds more than a
 * millisecond per request), and subscribes over one `graphql-ws` connection.
 */
class GraphQLClient {
    private readonly agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    private readonly ws: WsClient;
    private readonly bodies: Record<'root' | 'nested', string> = { root: JSON.stringify({ query: QUERIES.root }), nested: JSON.stringify({ query: QUERIES.nested }) };

    constructor(private readonly port: number) {
        this.ws = createClient({ url: `ws://127.0.0.1:${port}${PATH}`, webSocketImpl: WebSocket, lazy: false, retryAttempts: 0 });
    }

    query(name: 'root' | 'nested'): Promise<string> {
        const body = this.bodies[name];
        return new Promise((resolve, reject) => {
            const headers = { 'content-type': 'application/json', accept: 'application/graphql-response+json', 'content-length': Buffer.byteLength(body) };
            const req = http.request({ host: '127.0.0.1', port: this.port, path: PATH, method: 'POST', headers, agent: this.agent }, (res) => {
                const chunks: Buffer[] = [];
                res.on('data', (chunk: Buffer) => chunks.push(chunk));
                res.on('end', () => (res.statusCode === 200 ? resolve(Buffer.concat(chunks).toString()) : reject(new Error(`HTTP ${res.statusCode}`))));
                res.on('error', reject);
            });
            req.on('error', reject);
            req.end(body);
        });
    }

    /** Subscribes, receives the only event and waits until the subscription completes. */
    subscribe(): Promise<unknown[]> {
        return new Promise((resolve, reject) => {
            const events: unknown[] = [];
            this.ws.subscribe({ query: QUERIES.subscription }, { next: (event) => events.push(event), error: reject, complete: () => resolve(events) });
        });
    }

    async close(): Promise<void> {
        this.agent.destroy();
        await this.ws.dispose();
    }
}

/** The same API with graphql-http and graphql-ws alone, on one server. */
async function rawServer(port: number): Promise<{ server: Server; wss: WebSocketServer }> {
    const schema = rawSchema();
    const handler = createHandler({ schema });
    const server = createServer((req, res) => {
        if (req.url?.split('?')[0] === PATH) void handler(req, res);
        else res.writeHead(404).end();
    });
    const wss = new WebSocketServer({ server, path: PATH });
    useServer({ schema }, wss);
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    return { server, wss };
}

interface Ctx {
    app: { destroy(): Promise<void> };
    raw: { server: Server; wss: WebSocketServer };
    axispark: GraphQLClient;
    client: GraphQLClient;
}

export default defineSuite<Ctx>({
    package: '@axisparkjs/graphql',
    id: 'graphql.requests',
    version: 1,
    tier: 'app',
    description: `Queries over HTTP (one root field, and ${USER_COUNT} @ResolveField() calls) and a subscription over WebSocket, on loopback.`,
    baseline: { 'query-root': 'raw-query-root', 'query-nested': 'raw-query-nested', subscription: 'raw-subscription' },
    setup: async () => {
        const port = await freePort();
        const app = createApp({ plugins: [newerPlugin(GraphQLPlugin, GraphQLPluginOptionsFactory.create({ schema: SDL, path: PATH, port }))] });
        await app.init();
        await app.run();
        const rawPort = await freePort();
        const raw = await rawServer(rawPort);

        const ctx = { app, raw, axispark: new GraphQLClient(port), client: new GraphQLClient(rawPort) };
        for (const client of [ctx.axispark, ctx.client]) {
            expectData('root', JSON.parse(await client.query('root')));
            expectData('nested', JSON.parse(await client.query('nested')));
            const events = (await client.subscribe()) as { data?: unknown }[];
            if (events.length !== 1) throw new Error(`Unexpected events of the subscription: ${JSON.stringify(events)}`);
            expectData('subscription', events[0]);
        }
        return ctx;
    },
    tasks: {
        'query-root': (ctx) => ctx.axispark.query('root'),
        'query-nested': (ctx) => ctx.axispark.query('nested'),
        subscription: (ctx) => ctx.axispark.subscribe(),
        'raw-query-root': (ctx) => ctx.client.query('root'),
        'raw-query-nested': (ctx) => ctx.client.query('nested'),
        'raw-subscription': (ctx) => ctx.client.subscribe()
    },
    teardown: async (ctx) => {
        await ctx.axispark.close();
        await ctx.client.close();
        for (const socket of ctx.raw.wss.clients) socket.terminate();
        await new Promise<void>((resolve) => ctx.raw.wss.close(() => resolve()));
        ctx.raw.server.closeAllConnections();
        await new Promise<void>((resolve) => ctx.raw.server.close(() => resolve()));
        await ctx.app.destroy();
    }
});
