// NetRange Cloudflare Worker: static host + API proxy.
//
// This Worker used to be a second backend -- its own scan/coverage/auth
// implementation over a D1 database, sitting next to the Flask service on
// Render. The two diverged (different carrier table, different coverage
// math, stubbed /api/contours and /api/current), and scans written through
// the web build never reached the data the phone app saw.
//
// There is now exactly one backend: Flask (backend/app.py, Supabase). This
// Worker serves the Expo web export from the ASSETS binding and proxies
// every API / server-rendered path to it, so the web build and the native
// app share one dataset and one contract (see API_CONTRACT.md).
//
// API_ORIGIN (wrangler.jsonc `vars`) must point at the Flask deployment
// itself -- the Render service, https://netrange.onrender.com -- and must
// NOT be this Worker's own host, or requests would loop. The public domain
// is the front door; the origin behind it is Render.
//
// Proxied:  /api/*, /map, /widget.js, /download/*
// Static:   everything else, from the ASSETS binding (the `dist` export).

const DEFAULT_API_ORIGIN = 'https://netrange.onrender.com';

function isProxied(pathname) {
  return pathname.startsWith('/api/')
    || pathname === '/map'
    || pathname === '/widget.js'
    || pathname.startsWith('/download/');
}

function apiOrigin(env) {
  return String((env && env.API_ORIGIN) || DEFAULT_API_ORIGIN).replace(/\/+$/, '');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Expo Router matches routes case-sensitively, so /Sitemap (as typed in
    // an address bar) fell through to its unmatched-route page. Canonicalise
    // the one case-variant we know about instead of 404ing.
    if (url.pathname.toLowerCase() === '/sitemap' && url.pathname !== '/sitemap') {
      return Response.redirect(new URL('/sitemap' + url.search, request.url), 308);
    }
    if (!isProxied(url.pathname)) {
      return env.ASSETS.fetch(request);
    }

    const origin = apiOrigin(env);
    // Loop guard: if API_ORIGIN ever resolves to this Worker's own host,
    // proxying would recurse until the request times out. Fail fast with a
    // clear 502 instead of hanging every API call.
    try {
      if (new URL(origin).host === url.host) {
        return Response.json(
          { error: 'Backend misconfigured: API_ORIGIN points at this Worker.' },
          { status: 502 },
        );
      }
    } catch {
      return Response.json(
        { error: 'Backend misconfigured: invalid API_ORIGIN.' },
        { status: 502 },
      );
    }

    const target = origin + url.pathname + url.search;
    try {
      const upstream = await fetch(target, {
        method: request.method,
        headers: request.headers,
        body: request.method === 'GET' || request.method === 'HEAD'
          ? undefined
          : request.body,
        // Required when streaming a request body in a Worker.
        duplex: 'half',
      });
      return upstream;
    } catch {
      return Response.json(
        { error: 'Backend unavailable. Please try again later.' },
        { status: 502 },
      );
    }
  },

  // Keep-warm ping, run on the `*/10 * * * *` cron in wrangler.jsonc. The
  // Flask backend is on Render's free tier, which spins the instance down
  // after ~15 idle minutes; the first visit after that eats a cold start
  // that exceeds Cloudflare's proxy timeout and surfaces as a 522. Pinging
  // /api/health every 10 minutes keeps it awake. Best-effort by design: a
  // failure here just means the next real visit warms it up.
  async scheduled(_event, env) {
    try {
      await fetch(`${apiOrigin(env)}/api/health`, {
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      // intentionally swallowed -- see above
    }
  },
};
