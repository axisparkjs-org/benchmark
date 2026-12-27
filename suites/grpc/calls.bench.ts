import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { credentials, loadPackageDefinition, Server, ServerCredentials, type Client, type ServiceClientConstructor, type ServiceDefinition } from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { GrpcMethod, GrpcPlugin, GrpcPluginOptionsFactory, GrpcRequest, GrpcService, GrpcStream } from '@axisparkjs/grpc';
import { createApp, newerPlugin } from '../../fixtures/app';
import { freePort } from '../../fixtures/ports';
import { defineSuite } from '../../runner/define-suite';

const PROTO = `
syntax = "proto3";
package bench.v1;

message GetItemRequest { string id = 1; }
message ListItemsRequest { int32 count = 1; }
message Item { string id = 1; string name = 2; int32 quantity = 3; }
message Total { int32 count = 1; int32 quantity = 2; }

service ItemService {
    rpc GetItem(GetItemRequest) returns (Item);
    rpc ListItems(ListItemsRequest) returns (stream Item);
    rpc SumItems(stream Item) returns (Total);
}
`;

/** The options of `@grpc/proto-loader` that the plugin uses by default, so both servers decode the same messages. */
const LOADER_OPTIONS = { keepCase: false, longs: String, enums: String, defaults: true, oneofs: true };

/** Messages of every streaming call, in both directions. */
const STREAM_SIZE = 10;

function item(id: string, index = 0) {
    return { id, name: `Item ${id}`, quantity: index };
}

@GrpcService('bench.v1.ItemService')
class ItemGrpcService {
    @GrpcMethod()
    getItem(@GrpcRequest() request: { id: string }) {
        return item(request.id);
    }

    @GrpcMethod()
    async *listItems(@GrpcRequest() request: { count: number }) {
        for (let index = 0; index < request.count; index++) yield item(String(index), index);
    }

    @GrpcMethod()
    async sumItems(@GrpcStream() items: AsyncIterable<{ quantity: number }>) {
        let count = 0;
        let quantity = 0;
        for await (const received of items) {
            count++;
            quantity += received.quantity;
        }
        return { count, quantity };
    }
}
void ItemGrpcService;

type Callback<T> = (error: Error | null, value: T) => void;

/** The client of the generated service: the same one for both servers. */
interface ItemClient extends Client {
    getItem(request: { id: string }, callback: Callback<{ id: string }>): void;
    listItems(request: { count: number }): NodeJS.ReadableStream;
    sumItems(callback: Callback<{ count: number }>): { write(value: unknown): boolean; end(): void };
}

class ItemCaller {
    constructor(private readonly client: ItemClient) {}

    unary(): Promise<{ id: string }> {
        return new Promise((resolve, reject) => this.client.getItem({ id: '42' }, (error, value) => (error ? reject(error) : resolve(value))));
    }

    async serverStream(): Promise<number> {
        let received = 0;
        for await (const _item of this.client.listItems({ count: STREAM_SIZE })) received++;
        return received;
    }

    clientStream(): Promise<{ count: number }> {
        return new Promise((resolve, reject) => {
            const call = this.client.sumItems((error, value) => (error ? reject(error) : resolve(value)));
            for (let index = 0; index < STREAM_SIZE; index++) call.write(item(String(index), index));
            call.end();
        });
    }

    close(): void {
        this.client.close();
    }
}

/** The same service with @grpc/grpc-js alone. The implementation is keyed by the names of the proto. */
async function rawServer(service: ServiceDefinition, port: number): Promise<Server> {
    const server = new Server();
    server.addService(service, {
        GetItem: (call: { request: { id: string } }, callback: Callback<unknown>) => callback(null, item(call.request.id)),
        ListItems: (call: { request: { count: number }; write(value: unknown): boolean; end(): void }) => {
            for (let index = 0; index < call.request.count; index++) call.write(item(String(index), index));
            call.end();
        },
        SumItems: (call: NodeJS.ReadableStream, callback: Callback<unknown>) => {
            let count = 0;
            let quantity = 0;
            call.on('data', (received: { quantity: number }) => {
                count++;
                quantity += received.quantity;
            });
            call.on('end', () => callback(null, { count, quantity }));
        }
    });
    await new Promise<void>((resolve, reject) => server.bindAsync(`127.0.0.1:${port}`, ServerCredentials.createInsecure(), (error) => (error ? reject(error) : resolve())));
    return server;
}

interface Ctx {
    app: { destroy(): Promise<void> };
    raw: Server;
    dir: string;
    axispark: ItemCaller;
    client: ItemCaller;
}

export default defineSuite<Ctx>({
    package: '@axisparkjs/grpc',
    id: 'grpc.calls',
    version: 1,
    tier: 'app',
    description: `Unary, server streaming and client streaming calls (${STREAM_SIZE} messages) from a @grpc/grpc-js client, on loopback.`,
    baseline: { unary: 'raw-unary', 'server-stream': 'raw-server-stream', 'client-stream': 'raw-client-stream' },
    setup: async () => {
        // The plugin reads the protos from files relative to the base path of the application.
        const dir = mkdtempSync(join(tmpdir(), 'axispark-bench-grpc-'));
        writeFileSync(join(dir, 'items.proto'), PROTO);

        const port = await freePort();
        const app = createApp({
            basePath: dir,
            plugins: [newerPlugin(GrpcPlugin, GrpcPluginOptionsFactory.create({ protos: [{ file: 'items.proto' }], url: `127.0.0.1:${port}`, health: false }))]
        });
        await app.init();
        await app.run();

        const definition = loadPackageDefinition(loadSync(join(dir, 'items.proto'), LOADER_OPTIONS)) as unknown as { bench: { v1: { ItemService: ServiceClientConstructor } } };
        const ItemService = definition.bench.v1.ItemService;
        const rawPort = await freePort();
        const raw = await rawServer(ItemService.service, rawPort);

        const connect = (target: number) => new ItemCaller(new ItemService(`127.0.0.1:${target}`, credentials.createInsecure()) as unknown as ItemClient);
        const ctx = { app, raw, dir, axispark: connect(port), client: connect(rawPort) };
        for (const caller of [ctx.axispark, ctx.client]) {
            if ((await caller.unary()).id !== '42') throw new Error('Unexpected unary answer');
            if ((await caller.serverStream()) !== STREAM_SIZE) throw new Error('Unexpected number of streamed messages');
            if ((await caller.clientStream()).count !== STREAM_SIZE) throw new Error('Unexpected client streaming answer');
        }
        return ctx;
    },
    tasks: {
        unary: (ctx) => ctx.axispark.unary(),
        'server-stream': (ctx) => ctx.axispark.serverStream(),
        'client-stream': (ctx) => ctx.axispark.clientStream(),
        'raw-unary': (ctx) => ctx.client.unary(),
        'raw-server-stream': (ctx) => ctx.client.serverStream(),
        'raw-client-stream': (ctx) => ctx.client.clientStream()
    },
    teardown: async (ctx) => {
        ctx.axispark.close();
        ctx.client.close();
        await new Promise<void>((resolve) => ctx.raw.tryShutdown(() => resolve()));
        await ctx.app.destroy();
        rmSync(ctx.dir, { recursive: true, force: true });
    }
});
