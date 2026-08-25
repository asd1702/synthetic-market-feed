import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';

describe('synthetic feed configuration', () => {
  it('uses a per-symbol rate override instead of the global rate', () => {
    const config = loadConfig({
      PORT: '8081',
      SYNTHETIC_SYMBOLS: 'BTC/USD,ETH/USD,SOL/USD',
      SYNTHETIC_TICKS_PER_SECOND: '10',
      SYNTHETIC_SYMBOL_RATES: 'BTC/USD:100,ETH/USD:50,SOL/USD:1',
    });

    expect(config.ticksPerSecond).toBe(10);
    expect(config.symbolRates.get('BTC/USD')).toBe(100);
    expect(config.symbolRates.get('SOL/USD')).toBe(1);
  });

  it('rejects a pause configuration that omits its duration', () => {
    expect(() => loadConfig({
      SYNTHETIC_PAUSE_SYMBOL: 'SOL/USD',
      SYNTHETIC_PAUSE_AFTER_MS: '1000',
    })).toThrow('must be configured together');
  });
});
