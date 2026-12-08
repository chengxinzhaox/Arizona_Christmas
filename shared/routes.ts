export type Page = 'home' | 'stage' | 'admin' | 'preview';

/**
 * Which page an address shows. The browser uses it to pick the view and the server uses it to
 * decide who may be served that view, so both always give the same answer for the same address.
 */
export function pageOf(pathname: string): Page {
  const path = pathname.replace(/\/+$/, '');
  if (path === '/admin/preview') return 'preview';
  return path === '/stage' ? 'stage' : path === '/admin' ? 'admin' : 'home';
}

/** The big screen and the control room belong to the host alone. */
export function isHostPage(pathname: string): boolean {
  return pageOf(pathname) !== 'home';
}
