/** A tiny deterministic PRNG with no external dependency. */
export class SeededRandom {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    /* Keep the generator as the intended unsigned 32-bit state machine. */
    this.state = (
      this.state
      + 0x6D2B79F5
    ) >>> 0;

    let value = this.state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);

    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  }
}
