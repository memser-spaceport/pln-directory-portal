import { NextFunction, Request, Response } from 'express';
import { constants, gzip } from 'zlib';

/** Smaller answers go as they are: one member, team or role is far below this, and packing it saves no visible time. */
export const COMPRESS_MIN_BYTES = 32 * 1024;

/** The fastest level. The default level makes JSON about 15 % smaller still, for twice the CPU. */
const GZIP_LEVEL = constants.Z_BEST_SPEED;

/**
 * Routes that answer with a token, a key or a sign-in code. They stay unpacked: the size of a packed answer can tell
 * something about a secret that stands next to text from the request. Matched as a whole path segment.
 */
const SECRET_SEGMENTS = new Set([
  'auth',
  'connect',
  'deploy-keys',
  'email',
  'forest',
  'integration-keys',
  'integrations',
  'linkedin-verification',
  'mcp',
  'oauth',
  'otp',
  'partner-sign-in',
  'register',
  'sessions',
  'testing-users',
  'token',
]);

function mayHoldSecret(req: Request): boolean {
  return req.path
    .toLowerCase()
    .split('/')
    .some((segment) => SECRET_SEGMENTS.has(segment));
}

/**
 * Whether this answer is one whole JSON text worth packing. `Content-Length` is there only when the whole answer is
 * known (`res.json`, `res.send`), so a stream never passes: AI search, the LabOS agent and MCP write their chunks with
 * no length. Files and images are not JSON.
 */
function isPackable(req: Request, res: Response): boolean {
  const cacheControl = String(res.getHeader('Cache-Control') ?? '');
  return (
    !res.headersSent &&
    Number(res.getHeader('Content-Length')) >= COMPRESS_MIN_BYTES &&
    /^application\/([\w.-]+\+)?json\b/i.test(String(res.getHeader('Content-Type') ?? '')) &&
    !res.getHeader('Content-Encoding') &&
    !/no-transform|no-store/i.test(cacheControl) &&
    !mayHoldSecret(req)
  );
}

/** Sends large JSON answers with gzip when the client takes it. It replaces `res.end` only and leaves `res.write` alone. */
export function compressJson(req: Request, res: Response, next: NextFunction): void {
  const end = res.end as (...args: unknown[]) => Response;

  res.end = function (this: Response, ...args: unknown[]) {
    const [chunk, encoding] = args;
    const isWhole = typeof chunk === 'string' || Buffer.isBuffer(chunk);
    if (!isWhole || !isPackable(req, res)) return end.apply(res, args);

    // A cache on the way must keep the packed and the plain answer apart.
    res.vary('Accept-Encoding');
    if (!req.acceptsEncodings('gzip')) return end.apply(res, args);

    const body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string, encoding as BufferEncoding);
    gzip(body, { level: GZIP_LEVEL }, (error, packed) => {
      if (error) {
        end.call(res, body);
        return;
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', packed.length);
      end.call(res, packed);
    });
    return res;
  } as typeof res.end;

  next();
}
