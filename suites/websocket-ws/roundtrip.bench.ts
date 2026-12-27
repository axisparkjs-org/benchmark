import { once } from 'node:events';
import { WebSocket as WsClient, WebSocketServer } from 'ws';
import { WebSocket, WebSocketEvent, WebSocketPlugin, WsData } from '@axisparkjs/websocket';
import { WsWebSocketPluginOptionsFactory } from '@axisparkjs/websocket-ws';
import { createApp, newerPlugin } from '../../fixtures/app';
import { freePort } from '../../fixtures/ports';
import { defineSuite } from '../../runner/define-suite';

@WebSocket('/chat')
class ChatWebSocket {
    @WebSocketEvent('message')
    onMessage(@WsData() data: { text: string }) {
        return { received: data.text };
    }
}
void ChatWebSocket;

const PATH = '/websocket';

/** The same client for both servers: it sends the envelopes of the adapter and waits for the `ack` with their id. */
class EnvelopeClient {
    private readonly pending = new Map<number, (data: unknown) => void>();
    private nextId = 1;

    private constructor(private readonly socket: WsClient) {
        socket.on('message', (raw) => {
            const { event, id, data } = JSON.parse(raw.toString()) as { event: string; id: number; data: unknown };
            if (event !== 'ack') return;
            this.pending.get(id)?.(data);
            this.pending.delete(id);
        });
    }

    static async connect(port: number): Promise<EnvelopeClient> {
        const socket = new WsClient(`ws://127.0.0.1:${port}${PATH}/chat`, { perMessageDeflate: false });
        await once(socket, 'open');
        return new EnvelopeClient(socket);
    }

    request(event: string, data: unknown): Promise<unknown> {
        return new Promise((resolve) => {
            const id = this.nextId++;
            this.pending.set(id, resolve);
            this.socket.send(JSON.stringify({ event, data, id }));
        });
    }

    close(): void {
        this.socket.close();
    }
}

interface Ctx {
    app: { destroy(): Promise<void> };
    raw: WebSocketServer;
    axispark: EnvelopeClient;
    client: EnvelopeClient;
}

const MESSAGE = { text: 'hello' };

export default defineSuite<Ctx>({
    package: '@axisparkjs/websocket-ws',
    id: 'websocket-ws.roundtrip',
    version: 1,
    tier: 'app',
    description: 'Round trip of a message with acknowledgement between a standard WebSocket client and the server, on loopback.',
    baseline: 'raw-roundtrip',
    setup: async () => {
        const port = await freePort();
        const app = createApp({ plugins: [newerPlugin(WebSocketPlugin, WsWebSocketPluginOptionsFactory.create({ useHttpPluginServer: false, port, path: PATH }))] });
        await app.init();
        await app.run();

        // The same handler and envelopes with ws alone.
        const rawPort = await freePort();
        const raw = new WebSocketServer({ port: rawPort, path: `${PATH}/chat` });
        raw.on('connection', (socket) => {
            socket.on('message', (text) => {
                const { event, data, id } = JSON.parse(text.toString()) as { event: string; data: { text: string }; id: number };
                if (event === 'message') socket.send(JSON.stringify({ event: 'ack', id, data: { received: data.text } }));
            });
        });
        await once(raw, 'listening');

        const ctx = { app, raw, axispark: await EnvelopeClient.connect(port), client: await EnvelopeClient.connect(rawPort) };
        for (const client of [ctx.axispark, ctx.client]) {
            const timeout = new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('No answer in 5 s')), 5000).unref());
            const answer = (await Promise.race([client.request('message', MESSAGE), timeout])) as { received?: string };
            if (answer?.received !== 'hello') throw new Error(`Unexpected answer: ${JSON.stringify(answer)}`);
        }
        return ctx;
    },
    tasks: {
        roundtrip: (ctx) => ctx.axispark.request('message', MESSAGE),
        'raw-roundtrip': (ctx) => ctx.client.request('message', MESSAGE)
    },
    teardown: async (ctx) => {
        ctx.axispark.close();
        ctx.client.close();
        await new Promise<void>((resolve) => ctx.raw.close(() => resolve()));
        await ctx.app.destroy();
    }
});
