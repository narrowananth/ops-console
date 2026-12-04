import { describe, expect, it } from 'vitest';
import { usageFailure } from '../src/accounts/usage-source';

describe('usageFailure', () => {
  it.each([
    'Request failed with status 401: OAuth token has expired',
    'Unauthorized',
    'Not logged in · Please run /login',
    'Your session has expired. Please sign-in again',
    'OAuth token has been revoked',
    'invalid credentials',
    'Invalid API key',
    'The login expired',
  ])('reads "%s" as a sign-in that no longer works', (text) => {
    expect(usageFailure(new Error(text)).reason).toBe('auth');
  });

  it.each([
    'unable to verify the first certificate: certificate has expired',
    'x509: certificate has expired or is not yet valid',
    'usage request failed (429)',
    'Claude Code did not answer within 20 s',
    'connect ECONNREFUSED 127.0.0.1:8080',
    'getaddrinfo ENOTFOUND api.example.com',
    'signing in the proxy failed; design input is missing',
    'could not read catalog input',
    'proxy cache entry expired',
  ])('reads "%s" as a failed read', (text) => {
    expect(usageFailure(new Error(text)).reason).toBe('other');
  });

  it('keeps the first line, trimmed, at 200 characters', () => {
    expect(usageFailure(new Error(`  ${'x'.repeat(300)}\nsecond line`)).message).toBe('x'.repeat(200));
    expect(usageFailure(new Error('')).message).toBe('Claude Code did not answer');
  });
});
