import { readConfig } from './config.ts';
import { buildServer } from './server.ts';

async function main(): Promise<void> {
  const config = readConfig();
  const { app, ctx } = await buildServer({ config, env: process.env, background: true });

  let closing = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (closing) return;
    closing = true;
    console.log(`${signal} received, shutting down`);
    app.close().then(() => process.exit(0), () => {
      console.error('Shutdown failed');
      process.exit(1);
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  await app.listen({ host: config.host, port: config.port });
  console.log(`Planar ${ctx.version} is listening on port ${config.port}`);
  // Not awaited: getting a certificate takes a while and must not delay anything.
  void ctx.https.start(app.routing);
  if (ctx.accounts.count() === 0) {
    console.log(`\n  Open Planar in a browser to create the administrator account.\n  Setup code: ${ctx.setupCode}\n`);
  }
}

main().catch((error: unknown) => {
  // Configuration mistakes are for people to read: no stack trace.
  console.error(error instanceof Error ? `Planar could not start: ${error.message}` : error);
  process.exit(1);
});
