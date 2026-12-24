// Tests for the Worker proxy (worker/index.js).
//
// Run with: node --test worker/proxy.test.mjs
//
// The Worker is a thin static host + API proxy; these tests pin the routing
// contract: /api/*, /map, /widget.js and /download/* go to the Flask origin
// (API_ORIGIN), everything else comes from the ASSETS binding, and an
// upstream failure surfaces as 502 instead of a hung request.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import worker from './index.js';

// `beforeEach` re-installs the stub before every test, so tests that replace
// globalThis.fetch (the 502 case) cannot leak state into the next one.
let upstreamCalls;

beforeEach(() => {
  upstreamCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    upstreamCalls.push({ url, init });
    return new Response(JSON.stringify({ proxied: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
});

const env = {
  API_ORIGIN: 'https://api.example.test/',
  ASSETS: {
    fetch: async (request) => new Response(`asset:${new URL(request.url).pathname}`),
  },
};

test('API paths are proxied to API_ORIGIN with method, query and body', async () => {
  const res = await worker.fetch(new Request('https://worker.test/api/scan', {
    method: 'POST',
    headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({ wifi: [] }),
  }), env);

  assert.equal(res.status, 200);
  assert.equal(upstreamCalls.length, 1);
  assert.equal(upstreamCalls[0].url, 'https://api.example.test/api/scan');
  assert.equal(upstreamCalls[0].init.method, 'POST');
  assert.equal(upstreamCalls[0].init.headers.get('Authorization'), 'Bearer tok');

  const res2 = await worker.fetch(new Request('https://worker.test/api/heatmap?ssid=MTN'), env);
  assert.equal(upstreamCalls[1].url, 'https://api.example.test/api/heatmap?ssid=MTN');
  assert.equal(upstreamCalls[1].init.body, undefined);
});

test('/map, /widget.js and /download/* are proxied', async () => {
  for (const path of ['/map?app=1', '/widget.js', '/download/netrange.apk']) {
    await worker.fetch(new Request(`https://worker.test${path}`), env);
  }
  assert.deepEqual(upstreamCalls.map((c) => c.url), [
    'https://api.example.test/map?app=1',
    'https://api.example.test/widget.js',
    'https://api.example.test/download/netrange.apk',
  ]);
});

test('case-variant /Sitemap redirects to the canonical lowercase route', async () => {
  for (const path of ['/Sitemap', '/SITEMAP']) {
    const res = await worker.fetch(new Request(`https://worker.test${path}`), env);
    assert.equal(res.status, 308);
    assert.equal(res.headers.get('location'), `https://worker.test/sitemap`);
  }
  const res = await worker.fetch(new Request('https://worker.test/sitemap'), env);
  assert.equal(res.status, 200); // canonical path is not redirected
});

test('non-API paths are served from ASSETS untouched', async () => {
  const res = await worker.fetch(new Request('https://worker.test/_expo/static/js/web/entry.js'), env);
  assert.equal(await res.text(), 'asset:/_expo/static/js/web/entry.js');
  assert.equal(upstreamCalls.length, 0);
});

test('API_ORIGIN defaults to the Render origin when unset', async () => {
  await worker.fetch(new Request('https://worker.test/api/version'), { ASSETS: env.ASSETS });
  assert.equal(upstreamCalls[0].url, 'https://netrange.onrender.com/api/version');
});

test('API_ORIGIN pointing at this Worker fails fast instead of looping', async () => {
  const selfEnv = { ...env, API_ORIGIN: 'https://worker.test' };
  const res = await worker.fetch(new Request('https://worker.test/api/health'), selfEnv);
  assert.equal(res.status, 502);
  assert.equal(upstreamCalls.length, 0);
});

test('scheduled keep-warm pings the origin health endpoint', async () => {
  await worker.scheduled({}, env);
  assert.equal(upstreamCalls.length, 1);
  assert.equal(upstreamCalls[0].url, 'https://api.example.test/api/health');
});

test('upstream failure becomes a 502, not an exception', async () => {
  globalThis.fetch = async () => { throw new Error('connection refused'); };
  const res = await worker.fetch(new Request('https://worker.test/api/health'), env);
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error, 'Backend unavailable. Please try again later.');
});
