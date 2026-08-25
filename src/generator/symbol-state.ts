import type { PriceEvent } from '../protocol/twelvedata.protocol';
import { SeededRandom } from './seeded-random';

export class SymbolState {
  private price: number;
  private lastTimestampSec = 0;

  constructor(
    private readonly symbol: string,
    initialPrice: number,
    private readonly random: SeededRandom,
    private readonly minimumPrice = 0.01,
  ) {
    this.price = initialPrice;
  }

  next(timestampMs: number): PriceEvent {
    const rawDelta = (this.random.next() - 0.5) * this.price * 0.002;
    this.price = roundPrice(Math.max(
      this.minimumPrice,
      this.price + rawDelta,
    ));

    const wallClockTimestampSec = Math.floor(timestampMs / 1000);
    this.lastTimestampSec = Math.max(
      this.lastTimestampSec,
      wallClockTimestampSec,
    );

    return {
      event: 'price',
      symbol: this.symbol,
      price: this.price,
      timestamp: this.lastTimestampSec,
    };
  }

  getPrice(): number {
    return this.price;
  }
}

function roundPrice(value: number): number {
  return Math.round(value * 100) / 100;
}
