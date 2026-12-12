import { createSignalingServer } from './server.js';

async function main(): Promise<void> {
  const host = process.env.HOST ?? '127.0.0.1';
  const port = Number(process.env.PORT ?? '8443');

  const server = await createSignalingServer({ host, port });
  // Only announce local listening endpoint; never log peer IPs, tokens, or payloads
  process.stdout.write(
    `[nullmesh-signaling] RAM-only zero-log rendezvous listening on ${server.url} (cap=6 peers/room)\n`
  );

  const shutdown = async () => {
    await server.destroy();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  process.stderr.write(`[nullmesh-signaling] fatal startup error: ${String(err)}\n`);
  process.exit(1);
});
