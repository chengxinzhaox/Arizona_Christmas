// Daily backup, run by its own systemd timer with this project's Node runtime:
//
//   DATA_DIR=… UPLOADS_DIR=… BACKUP_DIR=… node tools/backup.mjs
//
// Writes one archive holding a consistent snapshot of the database (taken through SQLite's
// backup API, so a write in progress cannot tear it) together with the photos and avatars,
// then keeps the newest BACKUP_KEEP archives made by this script. It never touches the live files.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

const required = (name) => {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`${name} is required`);
    process.exit(2);
  }
  return path.resolve(value);
};

const dataDir = required('DATA_DIR');
const uploadsDir = required('UPLOADS_DIR');
const backupDir = required('BACKUP_DIR');
const keep = Math.max(1, Number(process.env.BACKUP_KEEP ?? 14) || 14);
const pattern = /^backup-\d{8}-\d{6}\.tar$/;

const now = new Date();
const pad = (value) => String(value).padStart(2, '0');
const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
const work = path.join(backupDir, `.work-${stamp}`);
const archive = path.join(backupDir, `backup-${stamp}.tar`);

mkdirSync(backupDir, { recursive: true, mode: 0o700 });
mkdirSync(work, { mode: 0o700 });

try {
  const snapshot = path.join(work, 'christmas.sqlite');
  const live = new DatabaseSync(path.join(dataDir, 'christmas.sqlite'), { readOnly: true });
  await backup(live, snapshot);
  live.close();

  // The snapshot must open cleanly before it is worth keeping.
  const copy = new DatabaseSync(snapshot, { readOnly: true });
  const check = copy.prepare('PRAGMA integrity_check').get();
  const photos = copy.prepare('SELECT COUNT(*) AS n FROM photos').get().n;
  const users = copy.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  copy.close();
  if (check.integrity_check !== 'ok') throw new Error('snapshot failed its integrity check');

  const parts = ['-C', work, 'christmas.sqlite'];
  if (existsSync(path.join(dataDir, 'avatars'))) parts.push('-C', dataDir, 'avatars');
  if (existsSync(uploadsDir)) parts.push('-C', path.dirname(uploadsDir), path.basename(uploadsDir));
  // Photos are already compressed, so the archive is stored, not squeezed.
  execFileSync('tar', ['-cf', `${archive}.partial`, ...parts], { stdio: ['ignore', 'ignore', 'inherit'] });
  const listed = execFileSync('tar', ['-tf', `${archive}.partial`]).toString().split('\n');
  if (!listed.includes('christmas.sqlite')) throw new Error('archive is missing the database');
  // Every photo row needs its file, or the archive would not restore to a working site.
  const files = listed.filter((entry) => entry.startsWith(`${path.basename(uploadsDir)}/`) && !entry.endsWith('/') && !entry.endsWith('.thumb')).length;
  if (files < photos) throw new Error(`archive holds ${files} photo files for ${photos} photos`);
  renameSync(`${archive}.partial`, archive);

  const mine = readdirSync(backupDir).filter((name) => pattern.test(name)).sort();
  const expired = mine.slice(0, Math.max(0, mine.length - keep));
  for (const name of expired) rmSync(path.join(backupDir, name));

  console.log(
    JSON.stringify({
      event: 'backup_done',
      archive: path.basename(archive),
      bytes: statSync(archive).size,
      users,
      photos,
      kept: mine.length - expired.length,
      removed: expired.length,
    }),
  );
} catch (error) {
  rmSync(`${archive}.partial`, { force: true });
  console.error(JSON.stringify({ event: 'backup_failed', message: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
