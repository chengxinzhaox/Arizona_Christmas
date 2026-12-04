import { mkdirSync, readFileSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { Auth } from './auth.ts';
import { ConfigError, loadConfig } from './config.ts';
import { openDatabase } from './db.ts';
import { Demo } from './demo.ts';
import { Game } from './game.ts';
import { Hub } from './hub.ts';
import { FilePhotoStore } from './storage.ts';

function main(): void {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`Configuration error: ${error.message}`);
      process.exit(78);
    }
    throw error;
  }

  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  const db = openDatabase(path.join(config.dataDir, 'christmas.sqlite'));
  const hub = new Hub();
  const photos = new FilePhotoStore(config.uploadsDir);
  const auth = new Auth(db, config, hub.bump);
  const login = { feishu: config.feishu !== null, dev: config.devLogin };
  const game = new Game({
    db,
    photos,
    maxPhotosPerUser: config.maxPhotosPerUser,
    joinUrl: config.publicBaseUrl,
    login,
    isAdmin: auth.isAdmin,
    onChange: hub.bump,
    version: () => hub.current,
  });
  const demo = new Demo({ joinUrl: config.publicBaseUrl, onChange: hub.bump, version: () => hub.current });

  const { app, closeStreams } = createApp({
    config,
    hub,
    auth,
    game,
    demo,
    health: () => {
      let dbOk = false;
      try {
        dbOk = (db.prepare('SELECT 1 AS ok').get() as { ok: number }).ok === 1;
      } catch {
        dbOk = false;
      }
      return { db: dbOk, uploads: photos.writable() };
    },
  });

  const tlsOptions = config.tls
    ? {
        createServer: createHttpsServer,
        serverOptions: { cert: readFileSync(config.tls.certFile), key: readFileSync(config.tls.keyFile) },
      }
    : {};

  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port, ...tlsOptions }, (info) => {
    console.log(
      JSON.stringify({
        event: 'listening',
        address: info.address,
        port: info.port,
        tls: config.tls !== null,
        publicBaseUrl: config.publicBaseUrl,
        release: config.release,
        feishu: login.feishu,
        devLogin: login.dev,
        admins: config.adminIds.size,
      }),
    );
  });

  server.on('error', (error: NodeJS.ErrnoException) => {
    console.error(JSON.stringify({ event: 'server_error', code: error.code ?? null, message: error.message }));
    process.exit(1);
  });

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(JSON.stringify({ event: 'stopping', signal }));
    closeStreams();
    demo.close();
    server.close(() => {
      db.close();
      process.exit(0);
    });
    // Do not let a stuck connection hold the restart hostage.
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

main();
