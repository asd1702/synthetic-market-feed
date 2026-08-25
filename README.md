# Synthetic Market Feed

`synthetic-market-feed`는 실제 거래소나 TwelveData의 가격 정확도를 재현하지 않는, 결정론적 WebSocket workload generator입니다. Chart Server의 multi-symbol processing, Kafka replay, global safe watermark, 부하·장애 주입 실험을 위한 최소 TwelveData-compatible contract만 제공합니다.

```text
WebSocket client
       │ subscribe
       ▼
Synthetic Market Feed
├─ BTC/USD generator
├─ ETH/USD generator
└─ SOL/USD generator
```

## Install and run

```bash
cp .env.example .env
npm install
npm run dev
```

The WebSocket endpoint is `ws://localhost:8081`. Query parameters such as `?apikey=dummy` are ignored deliberately.

## Protocol

Subscribe with the same minimal message used by `TwelveDataStream`:

```json
{
  "action": "subscribe",
  "params": {
    "symbols": "BTC/USD,ETH/USD,SOL/USD"
  }
}
```

The server immediately responds with a success or partial-success status:

```json
{
  "event": "subscribe-status",
  "status": "ok",
  "success": ["BTC/USD", "ETH/USD", "SOL/USD"],
  "fails": []
}
```

Unsupported symbols remain connection-local failures and do not stop the server. Price events are emitted only to connections subscribed to the event symbol:

```json
{
  "event": "price",
  "symbol": "BTC/USD",
  "price": 80001.25,
  "timestamp": 1787636000
}
```

`timestamp` is Unix seconds and never moves backward within a symbol. A heartbeat event is emitted to every connected client at the configured interval.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8081` | WebSocket listen port |
| `SYNTHETIC_SEED` | `42` | Deterministic generator seed |
| `SYNTHETIC_SYMBOLS` | `BTC/USD,ETH/USD,SOL/USD` | Supported symbols |
| `SYNTHETIC_INITIAL_PRICES` | BTC `80000`, ETH `3000`, SOL `150` | Per-symbol initial price mapping |
| `SYNTHETIC_TICKS_PER_SECOND` | `10` | Fallback **per-symbol** TPS |
| `SYNTHETIC_SYMBOL_RATES` | empty | Per-symbol rate overrides, e.g. `BTC/USD:100,ETH/USD:50,SOL/USD:1` |
| `SYNTHETIC_HEARTBEAT_INTERVAL_MS` | `10000` | Heartbeat interval; `0` disables it |

With three symbols and `SYNTHETIC_TICKS_PER_SECOND=10`, the generator targets roughly 30 total ticks/second: 10 for each symbol. Each symbol owns an independent seeded random state, so changing BTC's rate does not alter ETH's price sequence. Scheduling runs in 10ms turns and emits every tick due in that turn; e.g. a `5000` TPS symbol emits 50 ticks per turn instead of being silently capped by a 1ms timer.

## Pause failure injection

Pause one configured symbol without interrupting the others:

```env
SYNTHETIC_PAUSE_SYMBOL=SOL/USD
SYNTHETIC_PAUSE_AFTER_MS=10000
SYNTHETIC_PAUSE_DURATION_MS=30000
```

After 10 seconds SOL/USD pauses for 30 seconds; BTC/USD and ETH/USD continue. This is useful for observing how a slow symbol holds the Candle Processor's global replay watermark. Burst mode is intentionally not implemented in v1.

## Docker

```bash
docker compose up --build
```

Docker clients connect to `ws://synthetic-market-feed:8081`; host clients connect to `ws://localhost:8081`.

## Chart-server integration prerequisite

The current Chart Server must support a TwelveData WebSocket URL override before it can point at this server. When that override exists, use an environment value such as:

```env
STREAM_SYMBOLS=BTC/USD,ETH/USD,SOL/USD
CANDLE_PROCESSOR_SYMBOLS=BTC/USD,ETH/USD,SOL/USD
TWELVEDATA_WS_URL=ws://localhost:8081
```

This repository does **not** modify chart-server. If chart-server runs inside Docker, the URL must be `ws://synthetic-market-feed:8081` on a shared Docker network.

## Verification

```bash
npm run typecheck
npm test
npm run build
docker build .
```
