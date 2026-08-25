import { config } from './config';
import { SyntheticFeedServer } from './server/synthetic-feed.server';

async function main(): Promise<void> {
  const server = new SyntheticFeedServer({ config });

  const shutdown = async (signal: string): Promise<void> => {
    console.info(JSON.stringify({
      level: 'info',
      event: 'synthetic_feed_shutdown_requested',
      signal,
    }));

    await server.stop();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  await server.start();
}

main().catch((error) => {
  console.error(JSON.stringify({
    level: 'error',
    event: 'synthetic_feed_start_failed',
    error: error instanceof Error ? error.message : String(error),
  }));
  process.exit(1);
});
