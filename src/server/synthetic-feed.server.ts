import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import type { SyntheticFeedConfig } from '../config';
import { MarketGenerator } from '../generator/market-generator';
import type {
  HeartbeatEvent,
  PriceEvent,
  ProtocolErrorEvent,
  SubscribeStatusEvent,
} from '../protocol/twelvedata.protocol';
import {
  parseClientRequest,
  parseSymbols,
} from '../protocol/twelvedata.protocol';

const RATE_SCHEDULER_INTERVAL_MS = 10;

export interface FeedLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export const consoleLogger: FeedLogger = {
  info: (message, fields) => console.info(formatLog('info', message, fields)),
  warn: (message, fields) => console.warn(formatLog('warn', message, fields)),
  error: (message, fields) => console.error(formatLog('error', message, fields)),
};

interface ClientSession {
  socket: WebSocket;
  subscriptions: Set<string>;
}

export interface SyntheticFeedServerOptions {
  config: SyntheticFeedConfig;
  logger?: FeedLogger;
  now?: () => number;
}

/**
 * Minimal TwelveData-compatible test workload server. It deliberately owns no
 * persistence or market semantics beyond deterministic price tick generation.
 */
export class SyntheticFeedServer extends EventEmitter {
  private readonly generator: MarketGenerator;
  private readonly symbolRates: ReadonlyMap<string, number>;
  private readonly sessions = new Set<ClientSession>();
  private readonly pausedSymbols = new Set<string>();
  private readonly tickTimers = new Map<string, NodeJS.Timeout>();
  private readonly tickRemainders = new Map<string, number>();

  private webSocketServer: WebSocketServer | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private pauseStartTimer: NodeJS.Timeout | null = null;
  private pauseEndTimer: NodeJS.Timeout | null = null;
  private ticking = false;

  private readonly logger: FeedLogger;
  private readonly now: () => number;

  constructor(private readonly options: SyntheticFeedServerOptions) {
    super();

    this.generator = new MarketGenerator(
      options.config.symbols,
      options.config.seed,
    );
    this.symbolRates = options.config.symbolRates;
    this.logger = options.logger ?? consoleLogger;
    this.now = options.now ?? Date.now;
  }

  async start(): Promise<void> {
    if (this.webSocketServer) {
      return;
    }

    const webSocketServer = new WebSocketServer({
      port: this.options.config.port,
    });

    this.webSocketServer = webSocketServer;
    webSocketServer.on('connection', (socket) => {
      this.registerConnection(socket);
    });

    await new Promise<void>((resolve, reject) => {
      webSocketServer.once('listening', resolve);
      webSocketServer.once('error', reject);
    }).catch((error) => {
      this.webSocketServer = null;
      throw error;
    });

    this.startTickGeneration();
    this.startHeartbeat();
    this.startFailureInjection();

    this.logger.info('synthetic market feed started', {
      event: 'synthetic_feed_started',
      port: this.getPort(),
      seed: this.options.config.seed,
      symbols: this.generator.getSymbols(),
      rates: Object.fromEntries(
        this.generator.getSymbols().map((symbol) => [
          symbol,
          this.getSymbolRate(symbol),
        ]),
      ),
    });
  }

  async stop(): Promise<void> {
    this.stopTickGeneration();
    this.stopHeartbeat();
    this.clearPauseTimers();

    for (const session of this.sessions) {
      session.socket.terminate();
    }
    this.sessions.clear();

    const webSocketServer = this.webSocketServer;
    this.webSocketServer = null;

    if (!webSocketServer) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      webSocketServer.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });
  }

  /**
   * Starts one scheduler per symbol. Every turn emits the accumulated number
   * of ticks due at that rate, so rates above 1,000 TPS are not truncated to a
   * 1ms setInterval ceiling.
   */
  startTickGeneration(): void {
    if (this.ticking) {
      return;
    }

    this.ticking = true;

    for (const symbol of this.generator.getSymbols()) {
      const timer = setInterval(() => {
        this.emitDueTicks(symbol);
      }, RATE_SCHEDULER_INTERVAL_MS);

      this.tickTimers.set(symbol, timer);
      this.tickRemainders.set(symbol, 0);
    }
  }

  stopTickGeneration(): void {
    this.ticking = false;

    for (const timer of this.tickTimers.values()) {
      clearInterval(timer);
    }

    this.tickTimers.clear();
    this.tickRemainders.clear();
  }

  /** Exposed for deterministic tests and intentional workload injection. */
  emitTick(symbol: string, timestampMs = this.now()): PriceEvent | null {
    if (this.pausedSymbols.has(symbol)) {
      return null;
    }

    const tick = this.generator.nextTick(symbol, timestampMs);
    this.broadcast(tick, (session) => session.subscriptions.has(symbol));
    this.emit('tick', tick);

    return tick;
  }

  getPort(): number {
    const address = this.webSocketServer?.address();

    return address && typeof address !== 'string'
      ? (address as AddressInfo).port
      : this.options.config.port;
  }

  private registerConnection(socket: WebSocket): void {
    const session: ClientSession = {
      socket,
      subscriptions: new Set(),
    };

    this.sessions.add(session);
    this.logger.info('client connected', {
      event: 'synthetic_client_connected',
      clientCount: this.sessions.size,
    });

    socket.on('message', (data) => {
      this.handleClientMessage(session, data.toString());
    });

    socket.on('error', (error) => {
      this.logger.warn('client WebSocket error', {
        event: 'synthetic_client_error',
        error: error.message,
      });
    });

    socket.on('close', () => {
      this.sessions.delete(session);
      this.logger.info('client disconnected', {
        event: 'synthetic_client_disconnected',
        clientCount: this.sessions.size,
      });
    });
  }

  private handleClientMessage(session: ClientSession, data: string): void {
    try {
      const request = parseClientRequest(data);
      const requestedSymbols = parseSymbols(request.params.symbols);

      if (request.action === 'unsubscribe') {
        for (const symbol of requestedSymbols) {
          session.subscriptions.delete(symbol);
        }

        this.logger.info('symbols unsubscribed', {
          event: 'synthetic_symbols_unsubscribed',
          symbols: requestedSymbols,
        });
        return;
      }

      const supportedSymbols = new Set(this.generator.getSymbols());
      const success = requestedSymbols.filter((symbol) => supportedSymbols.has(symbol));
      const failed = requestedSymbols.filter((symbol) => !supportedSymbols.has(symbol));

      for (const symbol of success) {
        session.subscriptions.add(symbol);
      }

      const status: SubscribeStatusEvent = {
        event: 'subscribe-status',
        status: failed.length === 0 ? 'ok' : 'partial',
        success,
        fails: failed.map((symbol) => ({
          symbol,
          reason: 'unsupported symbol',
        })),
      };

      this.send(session.socket, status);
      this.logger.info('symbols subscribed', {
        event: 'synthetic_symbols_subscribed',
        symbols: success,
        failedSymbols: failed,
      });
    } catch (error) {
      this.send(session.socket, {
        event: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
      this.logger.warn('invalid client request', {
        event: 'synthetic_client_request_invalid',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private startHeartbeat(): void {
    if (this.options.config.heartbeatIntervalMs === 0) {
      return;
    }

    this.heartbeatTimer = setInterval(() => {
      const heartbeat: HeartbeatEvent = {
        event: 'heartbeat',
        timestamp: Math.floor(this.now() / 1_000),
      };

      this.broadcast(heartbeat, () => true);
    }, this.options.config.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /** Starts the optional environment-configured symbol pause experiment. */
  startFailureInjection(): void {
    const pause = this.options.config.pause;

    if (!pause) {
      return;
    }

    this.pauseStartTimer = setTimeout(() => {
      this.pausedSymbols.add(pause.symbol);
      this.logger.warn('symbol tick generation paused', {
        event: 'synthetic_symbol_paused',
        symbol: pause.symbol,
        durationMs: pause.durationMs,
      });

      this.pauseEndTimer = setTimeout(() => {
        this.pausedSymbols.delete(pause.symbol);
        this.logger.info('symbol tick generation resumed', {
          event: 'synthetic_symbol_resumed',
          symbol: pause.symbol,
        });
      }, pause.durationMs);
    }, pause.afterMs);
  }

  private clearPauseTimers(): void {
    if (this.pauseStartTimer) {
      clearTimeout(this.pauseStartTimer);
      this.pauseStartTimer = null;
    }

    if (this.pauseEndTimer) {
      clearTimeout(this.pauseEndTimer);
      this.pauseEndTimer = null;
    }
  }

  private getSymbolRate(symbol: string): number {
    return this.symbolRates.get(symbol)
      ?? this.options.config.ticksPerSecond;
  }

  private emitDueTicks(symbol: string): void {
    const ticksPerTurn = (
      this.getSymbolRate(symbol)
      * RATE_SCHEDULER_INTERVAL_MS
    ) / 1_000;
    const accumulated = ticksPerTurn
      + (this.tickRemainders.get(symbol) ?? 0);
    const tickCount = Math.floor(accumulated);

    this.tickRemainders.set(symbol, accumulated - tickCount);

    for (let index = 0; index < tickCount; index += 1) {
      this.emitTick(symbol);
    }
  }

  private broadcast(
    message: PriceEvent | HeartbeatEvent,
    shouldReceive: (session: ClientSession) => boolean,
  ): void {
    for (const session of this.sessions) {
      if (shouldReceive(session)) {
        this.send(session.socket, message);
      }
    }
  }

  private send(
    socket: WebSocket,
    message:
      | PriceEvent
      | HeartbeatEvent
      | SubscribeStatusEvent
      | ProtocolErrorEvent,
  ): void {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }
}

function formatLog(
  level: 'info' | 'warn' | 'error',
  message: string,
  fields?: Record<string, unknown>,
): string {
  return JSON.stringify({
    level,
    message,
    ...fields,
  });
}
