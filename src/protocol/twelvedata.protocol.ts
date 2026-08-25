export interface SubscribeRequest {
  action: 'subscribe';
  params: {
    symbols: string;
  };
}

export interface UnsubscribeRequest {
  action: 'unsubscribe';
  params: {
    symbols: string;
  };
}

export type ClientRequest = SubscribeRequest | UnsubscribeRequest;

export interface PriceEvent {
  event: 'price';
  symbol: string;
  price: number;
  /** Unix seconds. Values are non-decreasing within one symbol. */
  timestamp: number;
}

export interface HeartbeatEvent {
  event: 'heartbeat';
  timestamp: number;
}

export interface SubscribeStatusEvent {
  event: 'subscribe-status';
  status: 'ok' | 'partial';
  success: string[];
  fails: Array<{
    symbol: string;
    reason: 'unsupported symbol';
  }>;
}

export interface ProtocolErrorEvent {
  event: 'error';
  message: string;
}

export function parseClientRequest(data: string): ClientRequest {
  let parsed: unknown;

  try {
    parsed = JSON.parse(data);
  } catch {
    throw new Error('request must be valid JSON');
  }

  if (!isRecord(parsed)) {
    throw new Error('request must be an object');
  }

  if (parsed.action !== 'subscribe' && parsed.action !== 'unsubscribe') {
    throw new Error('unsupported action');
  }

  if (!isRecord(parsed.params) || typeof parsed.params.symbols !== 'string') {
    throw new Error('request params.symbols must be a string');
  }

  return {
    action: parsed.action,
    params: {
      symbols: parsed.params.symbols,
    },
  };
}

export function parseSymbols(value: string): string[] {
  return [...new Set(
    value
      .split(',')
      .map((symbol) => symbol.trim())
      .filter(Boolean),
  )];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
