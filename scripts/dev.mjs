// Runs the API server (restarting on change) and the Vite dev server together.
import { spawn } from 'node:child_process';

const apiPort = process.env.PORT ?? '4025';
const webPort = process.env.WEB_PORT ?? '5225';

const env = {
  ...process.env,
  NODE_ENV: 'development',
  HOST: '127.0.0.1',
  PORT: apiPort,
  WEB_PORT: webPort,
  API_ORIGIN: `http://127.0.0.1:${apiPort}`,
  DATA_DIR: process.env.DATA_DIR ?? '.data',
  // The browser talks to Vite, which proxies /api to the server.
  PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL ?? `http://127.0.0.1:${webPort}`,
  DEV_LOGIN: '1',
  ADMIN_IDS: process.env.ADMIN_IDS ?? 'dev:赵程鑫',
};

const children = [
  spawn(process.execPath, ['--watch-path=server', '--watch-path=shared', 'server/main.ts'], { stdio: 'inherit', env }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { stdio: 'inherit', env }),
];

let stopping = false;
const stop = (code = 0) => {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 300);
};

for (const child of children) child.on('exit', (code) => stop(code ?? 0));
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
