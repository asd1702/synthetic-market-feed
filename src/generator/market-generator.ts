import type { PriceEvent } from '../protocol/twelvedata.protocol';
import { SeededRandom } from './seeded-random';
import { SymbolState } from './symbol-state';

export interface SyntheticSymbol {
  symbol: string;
  initialPrice: number;
}

export class MarketGenerator {
  private readonly symbolStates = new Map<string, SymbolState>();

  constructor(symbols: readonly SyntheticSymbol[], seed: number) {
    for (const definition of symbols) {
      this.symbolStates.set(
        definition.symbol,
        new SymbolState(
          definition.symbol,
          definition.initialPrice,
          new SeededRandom(seedForSymbol(seed, definition.symbol)),
        ),
      );
    }
  }

  getSymbols(): string[] {
    return [...this.symbolStates.keys()];
  }

  nextTick(symbol: string, timestampMs = Date.now()): PriceEvent {
    const state = this.symbolStates.get(symbol);

    if (!state) {
      throw new Error(`Unsupported synthetic symbol: ${symbol}`);
    }

    return state.next(timestampMs);
  }

  getPrice(symbol: string): number {
    const state = this.symbolStates.get(symbol);

    if (!state) {
      throw new Error(`Unsupported synthetic symbol: ${symbol}`);
    }

    return state.getPrice();
  }
}

function seedForSymbol(seed: number, symbol: string): number {
  let hash = seed >>> 0;

  for (const character of symbol) {
    hash = Math.imul(hash ^ character.charCodeAt(0), 0x01000193);
  }

  return hash >>> 0;
}
