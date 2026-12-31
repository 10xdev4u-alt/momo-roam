/** Base path the app is served under, with a trailing slash (Vite `base`). */
export const BASE_PATH = import.meta.env.BASE_URL;

/** `/momo-roam/s/abc` -> `/s/abc`; paths outside the base are returned unchanged. */
export function stripBase(pathname: string, base = BASE_PATH): string {
  if (pathname === base || pathname === base.slice(0, -1)) return '/';
  if (pathname.startsWith(base)) return `/${pathname.slice(base.length)}`;
  return pathname;
}

/** `/s/abc` -> `/momo-roam/s/abc`; `/` -> `/momo-roam/`. */
export function withBase(localPath: string, base = BASE_PATH): string {
  return `${base.slice(0, -1)}${localPath}`;
}
