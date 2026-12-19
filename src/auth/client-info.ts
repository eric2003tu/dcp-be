import { isIP } from 'node:net';
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

/** Where a sign-in comes from, as shown to the account holder. */
export type ClientInfo = { device: string; ip: string; place: string };

type Headers = Record<string, string | string[] | undefined>;
type RequestLike = { headers: Headers; ip?: string | undefined };

/**
 * The DCS web app calls the API from its own server, so it passes on the
 * visitor's address and place. They only describe a sign-in to the account
 * holder: nothing is allowed or refused because of them.
 */
export const CLIENT_IP_HEADER = 'x-dcs-client-ip';
export const CLIENT_PLACE_HEADER = 'x-dcs-client-place';

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)?.split(',')[0]?.trim() ?? '';

const BROWSERS: [RegExp, string][] = [
  [/Edg(?:e|A|iOS)?\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
const SYSTEMS: [RegExp, string][] = [
  [/Android/, 'Android'],
  [/iPhone|iPad|iPod/, 'iOS'],
  [/Windows/, 'Windows'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/CrOS/, 'ChromeOS'],
  [/Linux/, 'Linux'],
];

/** "Chrome on Windows", from a User-Agent header. */
export function deviceOf(userAgent: string): string {
  const find = (list: [RegExp, string][]) => list.find(([pattern]) => pattern.test(userAgent))?.[1];
  const browser = find(BROWSERS);
  const system = find(SYSTEMS);
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? 'Unknown device';
}

/** Enough of an address to recognise it, not enough to identify a household: 41.186.x.x. */
export function maskIp(value: string): string {
  const ip = value.replace(/^::ffff:/i, '');
  if (isIP(ip) === 4) return `${ip.split('.').slice(0, 2).join('.')}.x.x`;
  if (isIP(ip) === 6) return `${ip.split(':').slice(0, 2).join(':')}:x`;
  return '';
}

export function clientInfo(request: RequestLike): ClientInfo {
  let place = first(request.headers[CLIENT_PLACE_HEADER]);
  try {
    place = decodeURIComponent(place);
  } catch {
    place = '';
  }
  return {
    device: deviceOf(first(request.headers['user-agent'])),
    ip: maskIp(first(request.headers[CLIENT_IP_HEADER])) || maskIp(request.ip ?? ''),
    place: place.replace(/[^\p{L}\p{M} ,.'’-]/gu, '').slice(0, 80),
  };
}

/** `@Client() client: ClientInfo` */
export const Client = createParamDecorator((_data: unknown, context: ExecutionContext) =>
  clientInfo(context.switchToHttp().getRequest<RequestLike>()),
);
