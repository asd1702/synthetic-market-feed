import dotenv from 'dotenv';
import type { SyntheticSymbol } from '../generator/market-generator';
import { parseSymbols } from '../protocol/twelvedata.protocol';

dotenv.config({ quiet: true });

const DEFAULT_INITIAL_PRICES: Record<string, number> = {
  'BTC/USD': 80_000,
  'ETH/USD': 3_000,
  'SOL/USD': 150,
};

export interface PauseConfiguration {
  symbol: string;
  afterMs: number;
  durationMs: number;
}

export interface SyntheticFeedConfig {
  port: number;
  seed: number;
  symbols: SyntheticSymbol[];
  ticksPerSecond: number;
  symbolRates: ReadonlyMap<string, number>;
  heartbeatIntervalMs: number;
  pause: PauseConfiguration | null;
}

export function loadConfig(
  environment: NodeJS.ProcessEnv = process.env,
): SyntheticFeedConfig {
  const configuredSymbols = parseSymbols(
    environment.SYNTHETIC_SYMBOLS
      ?? 'BTC/USD,ETH/USD,SOL/USD',
  );

  if (configuredSymbols.length === 0) {
    throw new Error('SYNTHETIC_SYMBOLS must contain at least one symbol');
  }

  const initialPrices = parseInitialPrices(
    environment.SYNTHETIC_INITIAL_PRICES,
  );
  const symbols = configuredSymbols.map((symbol) => {
    const initialPrice = initialPrices.get(symbol)
      ?? DEFAULT_INITIAL_PRICES[symbol];

    if (!initialPrice || !Number.isFinite(initialPrice) || initialPrice <= 0) {
      throw new Error(
        `SYNTHETIC_INITIAL_PRICES requires a positive initial price for ${symbol}`,
      );
    }

    return { symbol, initialPrice };
  });

  const ticksPerSecond = positiveInteger(
    environment.SYNTHETIC_TICKS_PER_SECOND ?? '10',
    'SYNTHETIC_TICKS_PER_SECOND',
  );
  const configuredSymbolSet = new Set(configuredSymbols);
  const symbolRates = parseSymbolRates(
    environment.SYNTHETIC_SYMBOL_RATES,
    configuredSymbolSet,
  );

  return {
    port: port(environment.PORT ?? '8081'),
    seed: integer(environment.SYNTHETIC_SEED ?? '42', 'SYNTHETIC_SEED'),
    symbols,
    ticksPerSecond,
    symbolRates,
    heartbeatIntervalMs: nonNegativeInteger(
      environment.SYNTHETIC_HEARTBEAT_INTERVAL_MS ?? '10000',
      'SYNTHETIC_HEARTBEAT_INTERVAL_MS',
    ),
    pause: parsePause(environment, configuredSymbolSet),
  };
}

export const config = loadConfig();

function parseInitialPrices(value: string | undefined): Map<string, number> {
  const prices = new Map<string, number>();

  if (!value?.trim()) {
    return prices;
  }

  for (const entry of value.split(',')) {
    const [symbol, rawPrice] = splitMapping(entry, 'SYNTHETIC_INITIAL_PRICES');
    const parsedPrice = Number(rawPrice);

    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      throw new Error(`Invalid initial price for ${symbol}`);
    }

    prices.set(symbol, parsedPrice);
  }

  return prices;
}

function parseSymbolRates(
  value: string | undefined,
  configuredSymbols: ReadonlySet<string>,
): ReadonlyMap<string, number> {
  const rates = new Map<string, number>();

  if (!value?.trim()) {
    return rates;
  }

  for (const entry of value.split(',')) {
    const [symbol, rawRate] = splitMapping(entry, 'SYNTHETIC_SYMBOL_RATES');

    if (!configuredSymbols.has(symbol)) {
      throw new Error(`SYNTHETIC_SYMBOL_RATES includes unconfigured symbol: ${symbol}`);
    }

    rates.set(symbol, positiveInteger(rawRate, `rate for ${symbol}`));
  }

  return rates;
}

function parsePause(
  environment: NodeJS.ProcessEnv,
  configuredSymbols: ReadonlySet<string>,
): PauseConfiguration | null {
  const pauseSymbol = environment.SYNTHETIC_PAUSE_SYMBOL?.trim();
  const pauseAfter = environment.SYNTHETIC_PAUSE_AFTER_MS?.trim();
  const pauseDuration = environment.SYNTHETIC_PAUSE_DURATION_MS?.trim();

  if (!pauseSymbol && !pauseAfter && !pauseDuration) {
    return null;
  }

  if (!pauseSymbol || !pauseAfter || !pauseDuration) {
    throw new Error(
      'SYNTHETIC_PAUSE_SYMBOL, SYNTHETIC_PAUSE_AFTER_MS, and SYNTHETIC_PAUSE_DURATION_MS must be configured together',
    );
  }

  if (!configuredSymbols.has(pauseSymbol)) {
    throw new Error(`SYNTHETIC_PAUSE_SYMBOL is not configured: ${pauseSymbol}`);
  }

  return {
    symbol: pauseSymbol,
    afterMs: nonNegativeInteger(pauseAfter, 'SYNTHETIC_PAUSE_AFTER_MS'),
    durationMs: positiveInteger(pauseDuration, 'SYNTHETIC_PAUSE_DURATION_MS'),
  };
}

function splitMapping(entry: string, name: string): [string, string] {
  const separator = entry.lastIndexOf(':');
  const symbol = entry.slice(0, separator).trim();
  const value = entry.slice(separator + 1).trim();

  if (separator <= 0 || !symbol || !value) {
    throw new Error(`Invalid ${name} entry: ${entry}`);
  }

  return [symbol, value];
}

function integer(value: string, name: string): number {
  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${name} must be a safe integer`);
  }

  return parsed;
}

function positiveInteger(value: string, name: string): number {
  const parsed = integer(value, name);

  if (parsed < 1) {
    throw new Error(`${name} must be at least 1`);
  }

  return parsed;
}

function nonNegativeInteger(value: string, name: string): number {
  const parsed = integer(value, name);

  if (parsed < 0) {
    throw new Error(`${name} must be non-negative`);
  }

  return parsed;
}

function port(value: string): number {
  const parsed = positiveInteger(value, 'PORT');

  if (parsed > 65_535) {
    throw new Error('PORT must be no greater than 65535');
  }

  return parsed;
}
