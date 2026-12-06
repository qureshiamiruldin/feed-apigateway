import { createPublicKey, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { errors, type JWTPayload, jwtVerify } from 'jose';
import type { JwtConfig } from '../../../config/configuration.js';

export interface VerifiedIdentity {
  readonly subject: string;
  /** From the space-separated OAuth2 `scope` claim; empty if absent or malformed. */
  readonly scopes: ReadonlySet<string>;
  readonly claims: JWTPayload;
}

export class JwtVerificationError extends Error {
  constructor(readonly reason: string) {
    super('JWT verification failed');
    this.name = 'JwtVerificationError';
  }
}

/**
 * Verifies RS/PS/ES/EdDSA-signed JWTs against static public keys.
 * Enforces algorithm allowlist (blocks `none` and HS* key-confusion), iss, aud,
 * exp (required), nbf/iat with clock tolerance, and a `sub` claim.
 */
export class JwtVerifier {
  constructor(
    private readonly keys: readonly KeyObject[],
    private readonly config: JwtConfig,
  ) {
    if (keys.length === 0) throw new Error('At least one JWT public key is required');
    for (const key of keys) {
      if (key.type !== 'public') throw new Error('JWT verification keys must be public keys');
    }
  }

  /** Reads PEM files at startup; fails fast if unreadable or not a public key. */
  static fromConfig(config: JwtConfig): JwtVerifier {
    const keys = config.publicKeyPaths.map((path) => {
      try {
        return createPublicKey(readFileSync(path, 'utf8'));
      } catch {
        throw new Error(`Cannot load JWT public key from ${path}`);
      }
    });
    return new JwtVerifier(keys, config);
  }

  async verify(token: string): Promise<VerifiedIdentity> {
    let lastReason = 'unknown';
    for (const key of this.keys) {
      try {
        const { payload } = await jwtVerify(token, key, {
          issuer: this.config.issuer,
          audience: this.config.audience,
          algorithms: [...this.config.algorithms],
          clockTolerance: this.config.clockToleranceS,
          requiredClaims: ['exp', 'sub'],
        });
        return identityFrom(payload);
      } catch (error) {
        if (error instanceof JwtVerificationError) throw error;
        lastReason = error instanceof errors.JOSEError ? error.code : 'invalid_token';
        // Only a signature mismatch justifies trying the rotation key.
        if (!(error instanceof errors.JWSSignatureVerificationFailed)) break;
      }
    }
    throw new JwtVerificationError(lastReason);
  }
}

/** Forwarded to upstreams as headers, so `sub` must be printable ASCII. */
const SAFE_SUBJECT = /^[\x20-\x7E]{1,255}$/;

function identityFrom(payload: JWTPayload): VerifiedIdentity {
  const subject = payload.sub ?? '';
  if (!SAFE_SUBJECT.test(subject)) throw new JwtVerificationError('invalid_sub');
  const scopes =
    typeof payload['scope'] === 'string' ? payload['scope'].split(' ').filter(Boolean) : [];
  return { subject, scopes: new Set(scopes), claims: payload };
}

/** Extracts a Bearer token from the Authorization header; null if absent/malformed. */
export function bearerToken(header: string | string[] | undefined): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]*)$/.exec(header.trim());
  return match?.[1] ?? null;
}
