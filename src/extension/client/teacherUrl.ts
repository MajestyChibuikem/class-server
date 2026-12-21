/**
 * Turn whatever address a student types into a WebSocket URL.
 *
 * Accepts what the teacher's panel shows (http://192.168.1.50:8765), a
 * WebSocket URL (ws://…, wss://…), or a bare address (192.168.1.50:8765 or
 * just 192.168.1.50, which gets the default port).
 * Returns null if it can't be read as an address.
 */
export function normalizeTeacherUrl(input: string, defaultPort = 8765): string | null {
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  let url: URL;
  try {
    url = new URL(hasScheme ? trimmed : `ws://${trimmed}`);
  } catch {
    return null;
  }

  const protocols: Record<string, string> = {
    'ws:': 'ws:',
    'wss:': 'wss:',
    'http:': 'ws:',
    'https:': 'wss:',
  };
  const protocol = protocols[url.protocol];
  if (!protocol || !url.hostname || url.username || url.password) {
    return null;
  }

  url.protocol = protocol;
  if (!hasScheme && !url.port) {
    url.port = String(defaultPort);
  }
  url.hash = '';

  const result = url.toString();
  return url.pathname === '/' && !url.search ? result.replace(/\/$/, '') : result;
}
