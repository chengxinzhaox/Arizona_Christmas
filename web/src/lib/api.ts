import { pageOf } from '../../../shared/routes.ts';

export class ApiFailure extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Rehearsal mode is carried in the page address so every stage request targets the made-up event. */
const page = pageOf(location.pathname);
export const rehearsal = page === 'preview' || (page === 'stage' && new URLSearchParams(location.search).get('demo') === '1');

export function memberUrl(path: string): string {
  return page === 'preview' ? `${path}?demo=member` : path;
}

export function withMode(path: string): string {
  if (!rehearsal) return path;
  return `${path}${path.includes('?') ? '&' : '?'}demo=1`;
}

async function parse<T>(response: Response): Promise<T> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Non-JSON bodies only happen when the server itself is unreachable or restarting.
  }
  if (!response.ok) {
    const error = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiFailure(error?.code ?? 'NETWORK', error?.message ?? '网络好像不太稳，请再试一次', response.status);
  }
  return body as T;
}

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  return parse<T>(await fetch(path, { credentials: 'same-origin', signal }));
}

export async function post<T = { ok: true }>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Xmas': '1' },
    body: JSON.stringify(body ?? {}),
  });
  return parse<T>(response);
}

export async function del(path: string): Promise<void> {
  await parse(await fetch(path, { method: 'DELETE', credentials: 'same-origin', headers: { 'X-Xmas': '1' } }));
}

export function photoUrl(id: string, kind: 'full' | 'thumb', demo = false): string {
  const path = `/api/photos/${id}/${kind}`;
  return demo ? `${path}?demo=1` : memberUrl(path);
}

export function messageOf(error: unknown): string {
  if (error instanceof ApiFailure) return error.message;
  return '网络好像不太稳，请再试一次';
}
