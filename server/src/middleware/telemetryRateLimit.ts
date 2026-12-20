import { Request, Response, NextFunction } from 'express';
import { config } from '../config';
import { validateDeviceApiKey } from '../services/telemetryIngest';

export interface TelemetryRateLimitOptions {
  windowMs?: number;
  maxPerDevice?: number;
  maxPerIp?: number;
  nowFn?: () => number;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

/**
 * Creates a rate-limiter middleware scoped exclusively to POST /api/telemetry/reading.
 *
 * - Authenticated requests (valid X-Device-Key + deviceId) are limited per
 *   authenticated deviceId so multiple hives behind one NAT/Wi-Fi router operate independently.
 * - Unauthenticated or malformed requests are limited by client IP so attackers
 *   cannot bypass limits by rotating unauthenticated deviceId strings.
 */
export function createTelemetryRateLimiter(options: TelemetryRateLimitOptions = {}) {
  const buckets = new Map<string, RateBucket>();
  const getNow = options.nowFn || (() => Date.now());

  const pruneExpired = (now: number) => {
    if (buckets.size < 500) return;
    for (const [key, bucket] of buckets.entries()) {
      if (bucket.resetAt <= now) {
        buckets.delete(key);
      }
    }
  };

  return (req: Request, res: Response, next: NextFunction): void => {
    const windowMs = options.windowMs ?? config.telemetryRateLimitWindowMs;
    const maxPerDevice = options.maxPerDevice ?? config.telemetryRateLimitMax;
    const maxPerIp = options.maxPerIp ?? config.telemetryUnauthRateLimitMax;
    const now = getNow();

    pruneExpired(now);

    const deviceKey = (req.header('X-Device-Key') || req.header('x-device-key'))?.trim();
    const rawDeviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : '';
    const isAuthenticatedDevice =
      Boolean(rawDeviceId) &&
      rawDeviceId.length <= 64 &&
      validateDeviceApiKey(deviceKey, rawDeviceId);

    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const bucketKey = isAuthenticatedDevice ? `device:${rawDeviceId}` : `ip:${clientIp}`;
    const limit = isAuthenticatedDevice ? maxPerDevice : maxPerIp;

    let bucket = buckets.get(bucketKey);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(bucketKey, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, limit - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (bucket.count > limit) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        success: false,
        error: 'Too many telemetry requests. Please maintain the 30-second reporting interval.',
      });
      return;
    }

    next();
  };
}
