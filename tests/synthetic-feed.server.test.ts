import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { SyntheticFeedConfig } from '../src/config';
import type { PriceEvent } from '../src/protocol/twelvedata.protocol';
import {
  SyntheticFeedServer,
  type FeedLogger,
} from '../src/server/synthetic-feed.server';

const silentLogger: FeedLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

const baseConfig: SyntheticFeedConfig = {
  port: 0,
  seed: 42,
  symbols: [
    { symbol: 'BTC/USD', initialPrice: 80_000 },
    { symbol: 'ETH/USD', initialPrice: 3_000 },
    { symbol: 'SOL/USD', initialPrice: 150 },
  ],
  ticksPerSecond: 1,
  symbolRates: new Map(),
  heartbeatIntervalMs: 0,
  pause: null,
};

const runningServers: SyntheticFeedServer[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(runningServers.splice(0).map((server) => server.stop()));
});

describe('SyntheticFeedServer subscriptions', () => {
  it('delivers ticks only for a connection subscription set', async () => {
    const server = await startServer();
    const client = await openClient(server);

    const status = nextJsonMessage(client);
    client.send(JSON.stringify({
      action: 'subscribe',
      params: { symbols: 'BTC/USD,ETH/USD' },
    }));

    await expect(status).resolves.toEqual({
      event: 'subscribe-status',
      status: 'ok',
      success: ['BTC/USD', 'ETH/USD'],
      fails: [],
    });

    const priceEvents: PriceEvent[] = [];
    client.on('message', (message) => {
      const parsed = JSON.parse(message.toString()) as { event?: string };
      if (parsed.event === 'price') {
        priceEvents.push(parsed as PriceEvent);
      }
    });

    server.emitTick('BTC/USD', 1_000);
    server.emitTick('ETH/USD', 1_000);
    server.emitTick('SOL/USD', 1_000);

    await vi.waitFor(() => {
      expect(priceEvents).toHaveLength(2);
    });
    expect(priceEvents.map((event) => event.symbol)).toEqual([
      'BTC/USD',
      'ETH/USD',
    ]);
  });

  it('keeps subscriptions isolated across multiple clients', async () => {
    const server = await startServer();
    const btcClient = await openClient(server);
    const ethClient = await openClient(server);

    await subscribe(btcClient, 'BTC/USD');
    await subscribe(ethClient, 'ETH/USD');

    const btcPrice = nextPriceMessage(btcClient);
    const ethPrice = nextPriceMessage(ethClient);
    server.emitTick('BTC/USD', 1_000);
    server.emitTick('ETH/USD', 1_000);

    await expect(btcPrice).resolves.toMatchObject({ symbol: 'BTC/USD' });
    await expect(ethPrice).resolves.toMatchObject({ symbol: 'ETH/USD' });
  });

  it('responds to malformed requests without stopping the server', async () => {
    const server = await startServer();
    const client = await openClient(server);
    const error = nextJsonMessage(client);

    client.send('{invalid-json');

    await expect(error).resolves.toEqual({
      event: 'error',
      message: 'request must be valid JSON',
    });
    expect(server.emitTick('BTC/USD', 1_000)).not.toBeNull();
  });
});

describe('SyntheticFeedServer rates and failure injection', () => {
  it('emits more ticks for a faster symbol rate', () => {
    vi.useFakeTimers();
    const server = new SyntheticFeedServer({
      config: {
        ...baseConfig,
        symbolRates: new Map([
          ['BTC/USD', 10],
          ['SOL/USD', 1],
        ]),
      },
      logger: silentLogger,
      now: () => 1_000,
    });
    const counts = new Map<string, number>();
    server.on('tick', (tick: PriceEvent) => {
      counts.set(tick.symbol, (counts.get(tick.symbol) ?? 0) + 1);
    });

    server.startTickGeneration();
    vi.advanceTimersByTime(1_000);
    server.stopTickGeneration();

    expect(counts.get('BTC/USD')).toBeGreaterThan(counts.get('SOL/USD') ?? 0);
  });

  it('emits all ticks due for a high symbol rate in scheduler batches', () => {
    vi.useFakeTimers();
    const server = new SyntheticFeedServer({
      config: {
        ...baseConfig,
        symbols: [{ symbol: 'BTC/USD', initialPrice: 80_000 }],
        symbolRates: new Map([['BTC/USD', 5_000]]),
      },
      logger: silentLogger,
      now: () => 1_000,
    });
    let emitted = 0;
    server.on('tick', () => {
      emitted += 1;
    });

    server.startTickGeneration();
    vi.advanceTimersByTime(10);
    server.stopTickGeneration();

    expect(emitted).toBe(50);
  });

  it('pauses one symbol while other symbols continue, then resumes it', () => {
    vi.useFakeTimers();
    const server = new SyntheticFeedServer({
      config: {
        ...baseConfig,
        symbols: baseConfig.symbols.filter((symbol) =>
          symbol.symbol === 'BTC/USD' || symbol.symbol === 'SOL/USD'),
        symbolRates: new Map([
          ['BTC/USD', 10],
          ['SOL/USD', 10],
        ]),
        pause: {
          symbol: 'SOL/USD',
          afterMs: 100,
          durationMs: 200,
        },
      },
      logger: silentLogger,
      now: () => 1_000,
    });
    const counts = new Map<string, number>();
    server.on('tick', (tick: PriceEvent) => {
      counts.set(tick.symbol, (counts.get(tick.symbol) ?? 0) + 1);
    });

    server.startTickGeneration();
    server.startFailureInjection();
    vi.advanceTimersByTime(300);

    expect(counts.get('BTC/USD')).toBeGreaterThan(counts.get('SOL/USD') ?? 0);

    vi.advanceTimersByTime(200);
    server.stopTickGeneration();

    expect(counts.get('SOL/USD')).toBeGreaterThan(1);
  });
});

async function startServer(): Promise<SyntheticFeedServer> {
  const server = new SyntheticFeedServer({
    config: baseConfig,
    logger: silentLogger,
  });
  runningServers.push(server);
  await server.start();

  return server;
}

function openClient(server: SyntheticFeedServer): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const client = new WebSocket(`ws://127.0.0.1:${server.getPort()}`);
    client.once('open', () => resolve(client));
    client.once('error', reject);
  });
}

async function subscribe(client: WebSocket, symbols: string): Promise<void> {
  const status = nextJsonMessage(client);
  client.send(JSON.stringify({
    action: 'subscribe',
    params: { symbols },
  }));
  await status;
}

function nextPriceMessage(client: WebSocket): Promise<PriceEvent> {
  return new Promise((resolve) => {
    const listener = (message: WebSocket.RawData) => {
      const parsed = JSON.parse(message.toString()) as { event?: string };

      if (parsed.event === 'price') {
        client.off('message', listener);
        resolve(parsed as PriceEvent);
      }
    };

    client.on('message', listener);
  });
}

function nextJsonMessage(client: WebSocket): Promise<unknown> {
  return new Promise((resolve) => {
    client.once('message', (message) => {
      resolve(JSON.parse(message.toString()));
    });
  });
}
