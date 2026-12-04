// Produces a self-contained release in dist/: one bundled server file, the built front end,
// the start script and a manifest. Nothing in it depends on node_modules at run time.
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as bundle } from 'esbuild';
import { build as buildWeb } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

const git = (...args) => {
  try {
    return execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
};

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

await buildWeb({ root: path.join(root, 'web'), configFile: path.join(root, 'vite.config.ts'), logLevel: 'warn' });

await bundle({
  entryPoints: [path.join(root, 'server/main.ts')],
  outfile: path.join(dist, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  legalComments: 'none',
  logLevel: 'warning',
});

copyFileSync(path.join(root, 'deploy/start.sh'), path.join(dist, 'start.sh'));
chmodSync(path.join(dist, 'start.sh'), 0o755);
// Shipped so each release can be checked on the server before it goes live.
mkdirSync(path.join(dist, 'tools'));
copyFileSync(path.join(root, 'scripts/smoke.mjs'), path.join(dist, 'tools/smoke.mjs'));
copyFileSync(path.join(root, 'scripts/backup.mjs'), path.join(dist, 'tools/backup.mjs'));

const manifest = {
  name: pkg.name,
  version: pkg.version,
  commit: git('rev-parse', 'HEAD') || null,
  // Uncommitted changes are part of what was built; say so rather than imply a clean tree.
  dirty: git('status', '--porcelain') !== '',
  builtAt: new Date().toISOString(),
  node: pkg.engines.node,
};
writeFileSync(path.join(dist, 'release.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`built ${manifest.name} ${manifest.version} ${manifest.commit?.slice(0, 10) ?? 'uncommitted'}${manifest.dirty ? ' (dirty)' : ''}`);
