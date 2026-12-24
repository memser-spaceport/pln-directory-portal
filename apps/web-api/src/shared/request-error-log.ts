import { types } from 'util';

/**
 * What the logs keep of a failed outgoing request (LAB-3800).
 *
 * The error of an HTTP client carries the request headers, with the access key in them, and the request and response
 * bodies. So a log gets named fields only, never the error itself. Every other value is logged as it is.
 */

type Fields = Record<string, unknown>;

/** How deep `forConsole` looks. console.log prints an object nested deeper than 2 levels as `[Object]`. */
const CONSOLE_DEPTH = 4;

export function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** The value if it is a string or a number. Never an object: it can hold headers or a body. */
export function plain(read: () => unknown): string | number | undefined {
  const value = attempt(read);
  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
}

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null;
}

/** The request inside an error of the OpenSearch client. */
function openSearchRequest(value: Fields): Fields | undefined {
  const request = ((value.meta as Fields | undefined)?.meta as Fields | undefined)?.request as Fields | undefined;
  return isObject(request?.params) ? request?.params : undefined;
}

/**
 * True for an axios error, a copy of its fields (winston makes one), an axios response, and an error of the AI SDK or
 * the OpenSearch client that carries the request.
 */
export function isRequestError(value: unknown): value is Fields {
  if (!isObject(value)) return false;
  return !!attempt(
    () =>
      value.isAxiosError === true ||
      (isObject(value.config) && isObject(value.config.headers)) ||
      'requestBodyValues' in value ||
      openSearchRequest(value)
  );
}

/** The address without its query, its credentials and the token the Telegram API takes in the path. */
function safeUrl(error: Fields): string | undefined {
  const config = attempt(() => error.config) as { url?: unknown; baseURL?: unknown } | undefined;
  const url = plain(() => config?.url) ?? plain(() => error.url) ?? plain(() => openSearchRequest(error)?.path);
  const base = plain(() => config?.baseURL);
  if (url === undefined && base === undefined) return undefined;
  const path = String(url ?? '');
  const full =
    base === undefined || /^[a-z][a-z\d+.-]*:/i.test(path)
      ? path
      : `${String(base).replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
  return full
    .replace(/[?#].*$/s, '')
    .replace(/\/\/[^/]*@/, '//')
    .replace(/\/bot[^/]*:[^/]*/, '/bot***');
}

export function errorFields(value: object) {
  const error = value as Fields;
  return {
    name: plain(() => error.name),
    message: plain(() => error.message),
    code: plain(() => error.code),
    status:
      plain(() => (error.response as Fields | undefined)?.status) ??
      plain(() => error.status) ??
      plain(() => error.statusCode),
  };
}

/** The stack is the name, the message and code positions, so it has no headers or bodies. */
export function requestErrorFields(value: object) {
  const error = value as Fields;
  return {
    ...errorFields(error),
    method: plain(() => (error.config as Fields).method) ?? plain(() => openSearchRequest(error)?.method),
    url: safeUrl(error),
    stack: plain(() => error.stack),
  };
}

/**
 * JSON.stringify that reduces every failed request in the value, at any depth. The replacer reads the holder because
 * its own argument is already the result of `toJSON`, and the one of an axios error includes the headers.
 */
export function safeJson(value: unknown): string {
  return JSON.stringify(value, function (this: Fields, key: string, current: unknown) {
    const original = this[key];
    return isRequestError(original) ? requestErrorFields(original) : current;
  });
}

/** The own values console.log prints, `cause` and `errors` included. It runs no getter, and neither does this. */
function ownValues(value: object): [PropertyKey, unknown][] {
  return Reflect.ownKeys(value).map((key) => [key, Object.getOwnPropertyDescriptor(value, key)?.value]);
}

function holdsRequestError(value: unknown, depth = 0): boolean {
  if (!isObject(value)) return false;
  if (isRequestError(value)) return true;
  return depth < CONSOLE_DEPTH && ownValues(value).some(([, inner]) => holdsRequestError(inner, depth + 1));
}

function copyWithout(value: unknown, copies: Map<object, unknown>, depth = 0): unknown {
  if (!isObject(value)) return value;
  if (isRequestError(value)) return requestErrorFields(value);
  if (copies.has(value)) return copies.get(value);
  if (depth >= CONSOLE_DEPTH) return '[Object]';
  // console.log prints the stack and the hidden cause of a real Error only.
  const copy = Array.isArray(value) ? [] : types.isNativeError(value) ? new Error() : {};
  Object.setPrototypeOf(copy, Object.getPrototypeOf(value));
  copies.set(value, copy);
  for (const [key, inner] of ownValues(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key) as PropertyDescriptor;
    if ('value' in descriptor) descriptor.value = copyWithout(inner, copies, depth + 1);
    Object.defineProperty(copy, key, descriptor);
  }
  return copy;
}

/** The value for console.log: the same one, or a copy with its failed requests reduced. */
export function forConsole(value: unknown): unknown {
  return holdsRequestError(value) ? copyWithout(value, new Map()) : value;
}
