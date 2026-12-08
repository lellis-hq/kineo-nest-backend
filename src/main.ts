import "reflect-metadata";
import "dotenv/config";

import { ConfigService } from "@nestjs/config";

import { createApp } from "./app";
import { errorMessage, logEvent } from "./lib/log";

async function bootstrap() {
  const app = await createApp();
  const config = app.get(ConfigService);
  const port = config.get<number>("port", 3000);

  if (config.get<boolean>("trustProxyImplied", false)) {
    // Nobody set TRUST_PROXY, so the application decided to trust a proxy. Behind
    // one that is right; exposed directly it makes `req.ip` — and the throttler
    // key derived from it — whatever the caller sent. One line at boot is what
    // makes that distinguishable from a deliberate choice.
    logEvent("config.trust_proxy_implied", {
      value: config.get<boolean>("trustProxy", false),
      nodeEnv: config.get<string>("nodeEnv"),
    });
  }

  // Let Nest own the signal handling: on SIGTERM/SIGINT/SIGHUP it runs
  // onModuleDestroy, beforeApplicationShutdown and onApplicationShutdown in
  // order, then terminates. `useProcessExit` keeps the exit code 0 the previous
  // hand-rolled handlers produced instead of re-raising the signal. Registering
  // the hooks ourselves is what the lifecycle documentation asks for, and it is
  // also what the e2e harness does, so tests and production now take the same
  // path.
  app.enableShutdownHooks([], { useProcessExit: true });

  await app.listen(port, "0.0.0.0");

  console.log(`Server running at http://localhost:${port}`);
}

void bootstrap().catch((error) => {
  console.error("Failed to start server", errorMessage(error));
  process.exit(1);
});
