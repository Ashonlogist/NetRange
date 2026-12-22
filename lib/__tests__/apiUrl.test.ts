/**
 * Backend URL resolution policy. Run with: npm test
 *
 * The bug these lock down: Providers.tsx and backgroundTask.ts each carried
 * their own copy of the default URL and the legacy-URL list, so a fix to one
 * did not reach the other -- a background scan could keep writing to a stale
 * Render deployment while the foreground app used the custom domain. There
 * is one resolver now; these tests pin its behaviour.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_API_URL, LEGACY_API_URLS, resolveApiUrl } from '../apiUrl.ts';

test('empty or missing stored URL resolves to the default', () => {
  assert.equal(resolveApiUrl(null), DEFAULT_API_URL);
  assert.equal(resolveApiUrl(undefined), DEFAULT_API_URL);
  assert.equal(resolveApiUrl(''), DEFAULT_API_URL);
  assert.equal(resolveApiUrl('   '), DEFAULT_API_URL);
});

test('legacy Render URLs migrate to the default', () => {
  for (const legacy of LEGACY_API_URLS) {
    assert.equal(resolveApiUrl(legacy), DEFAULT_API_URL, legacy);
    assert.equal(resolveApiUrl(`${legacy}/`), DEFAULT_API_URL, `${legacy}/`);
  }
});

test('a custom URL is kept, with trailing slashes stripped', () => {
  assert.equal(resolveApiUrl('http://192.168.1.5:5000'), 'http://192.168.1.5:5000');
  assert.equal(resolveApiUrl('http://192.168.1.5:5000///'), 'http://192.168.1.5:5000');
  assert.equal(resolveApiUrl('  https://example.test/  '), 'https://example.test');
});
