import { describe, expect, test } from 'bun:test';

import { admitRequest } from './bridge-auth';

const policy = { extensionOrigin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', token: 'x'.repeat(43) };
const host = '127.0.0.1:17373';

function admit(headers: Record<string, string>) {
  return admitRequest(new Headers({ host, ...headers }), policy);
}

describe('bridge admission', () => {
  test('web origins are refused even with a valid token', () => {
    for (const origin of ['https://example.com', 'http://127.0.0.1:17373', 'null']) {
      expect(admit({ origin, authorization: `Bearer ${policy.token}` }).ok).toBe(false);
    }
  });

  test('only the pinned extension origin gets the extension role', () => {
    expect(admit({ origin: policy.extensionOrigin })).toEqual({ ok: true, role: 'extension' });
    expect(admit({ origin: 'chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba' }).ok).toBe(false);
  });

  test('local clients get the cli role only with the exact bearer token', () => {
    expect(admit({ authorization: `Bearer ${policy.token}` })).toEqual({ ok: true, role: 'cli' });
    expect(admit({ authorization: `Bearer ${policy.token}x` })).toEqual({ ok: true, role: null });
    expect(admit({})).toEqual({ ok: true, role: null });
  });

  test('requests addressed to another host are refused', () => {
    const rebound = admitRequest(new Headers({ host: 'attacker.example:17373', authorization: `Bearer ${policy.token}` }), policy);
    expect(rebound.ok).toBe(false);
  });
});
