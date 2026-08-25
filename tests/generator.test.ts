import { describe, expect, it } from 'vitest';
import { MarketGenerator } from '../src/generator/market-generator';
import { SeededRandom } from '../src/generator/seeded-random';

describe('SeededRandom', () => {
  it('reproduces the same sequence for the same seed', () => {
    const first = new SeededRandom(42);
    const second = new SeededRandom(42);

    expect(Array.from({ length: 8 }, () => first.next())).toEqual(
      Array.from({ length: 8 }, () => second.next()),
    );
  });

  it('produces a different sequence for a different seed', () => {
    const first = new SeededRandom(42);
    const second = new SeededRandom(99);

    expect(Array.from({ length: 8 }, () => first.next())).not.toEqual(
      Array.from({ length: 8 }, () => second.next()),
    );
  });
});

describe('MarketGenerator', () => {
  const symbols = [
    { symbol: 'BTC/USD', initialPrice: 80_000 },
    { symbol: 'ETH/USD', initialPrice: 3_000 },
  ];

  it('keeps symbol price state isolated', () => {
    const generator = new MarketGenerator(symbols, 42);

    generator.nextTick('BTC/USD', 1_000);
    generator.nextTick('BTC/USD', 2_000);

    expect(generator.getPrice('ETH/USD')).toBe(3_000);
  });

  it('replays the same per-symbol price sequence for the same seed', () => {
    const first = new MarketGenerator(symbols, 42);
    const second = new MarketGenerator(symbols, 42);

    const firstPrices = [
      first.nextTick('BTC/USD', 1_000).price,
      first.nextTick('ETH/USD', 1_500).price,
      first.nextTick('BTC/USD', 2_000).price,
    ];
    const secondPrices = [
      second.nextTick('BTC/USD', 1_000).price,
      second.nextTick('ETH/USD', 1_500).price,
      second.nextTick('BTC/USD', 2_000).price,
    ];

    expect(firstPrices).toEqual(secondPrices);
  });
});
