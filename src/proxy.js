const express = require('express');
const zlib = require('zlib');
const { createProxyMiddleware } = require('http-proxy-middleware');
const {
  parseProxyRequest,
  assertSafeTarget,
  rewriteLocationHeader,
  rewriteCookiePath,
  rewriteSetCookie
} = require('./urlUtils');
const { rewriteHtml } = require('./htmlRewriter');
const { ProxyCache } = require('./cache');
const { solveCaptcha } = require('./captchaService');

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
]);

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isHtmlResponse(headers) {
  const contentType = String(headers['content-type'] || '').toLowerCase();
  return contentType.includes('text/html') || contentType.includes('application/xhtml+xml');
}

function stripHopHeaders(headers) {
  const output = {};
  Object.entries(headers).forEach(([key, value]) => {
    if (HOP_BY_HOP_HEADERS.has(key.toLowerCase())) return;
    output[key] = value;
  });
  return output;
}

function decompressBody(body, encoding) {
  if (!encoding) return Promise.resolve(body);

  const encoder = String(encoding)
    .toLowerCase()
    .split(',')
    .map((part) => part.trim())
    .pop();

  if (!encoder || encoder === 'identity') {
    return Promise.resolve(body);
  }

  return new Promise((resolve, reject) => {
    if (encoder === 'gzip' || encoder === 'x-gzip') {
      zlib.gunzip(body, (error, result) => (error ? reject(error) : resolve(result)));
      return;
    }

    if (encoder === 'deflate') {
      zlib.inflate(body, (error, result) => (error ? reject(error) : resolve(result)));
      return;
    }

    if (encoder === 'br') {
      zlib.brotliDecompress(body, (error, result) => (error ? reject(error) : resolve(result)));
      return;
    }

    resolve(body);
  });
}

function isSecureProxyRequest(req, config) {
  return Boolean(
    req.secure ||
      req.headers['x-forwarded-proto'] === 'https' ||
      (config.publicBaseUrl && config.publicBaseUrl.startsWith('https://'))
  );
}

function rewriteCookieForProxy(cookie, targetUrl, config, req) {
  let rewritten = rewriteSetCookie(cookie, targetUrl, config.proxyRoot);
  const secure = isSecureProxyRequest(req, config);

  if (!secure) {
    rewritten = rewritten.replace(/\s*Secure(?=;|$)/gi, '');
  }

  if (!/;\s*Path=/i.test(rewritten)) {
    rewritten = `${rewritten}; Path=${rewriteCookiePath('/', targetUrl, config.proxyRoot)}`;
  }

  return rewritten;
}

function prepareResponseHeaders(proxyRes, req, config) {
  const headers = stripHopHeaders({ ...proxyRes.headers });

  if (headers.location) {
    headers.location = rewriteLocationHeader(headers.location, req.targetUrl, config.proxyRoot);
  }

  if (headers['set-cookie']) {
    const secure = isSecureProxyRequest(req, config);
    const cookies = Array.isArray(headers['set-cookie']) ? headers['set-cookie'] : [headers['set-cookie']];
    headers['set-cookie'] = cookies.map((cookie) => rewriteCookieForProxy(cookie, req.targetUrl, config, req));

    if (!secure) {
      headers['set-cookie'] = headers['set-cookie'].map((cookie) => cookie.replace(/\s*Secure(?=;|$)/gi, ''));
    }
  }

  delete headers['content-encoding'];
  delete headers['content-length'];
  delete headers['content-security-policy'];
  delete headers['x-frame-options'];
  delete headers['report-to'];

  return headers;
}

function prepareProxyRequest(proxyReq, req) {
  proxyReq.setHeader('accept-encoding', 'identity');
  proxyReq.setHeader('x-forwarded-proto', req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http'));
  proxyReq.setHeader('x-forwarded-host', req.headers.host || '');
}

function sendCachedResponse(req, res, cached) {
  res.status(cached.statusCode);
  res.setHeader('x-proxy-cache', 'HIT');
  Object.entries(cached.headers).forEach(([key, value]) => {
    res.setHeader(key, value);
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  res.end(cached.body);
}

function cacheHeadersForStorage(headers) {
  const output = stripHopHeaders({ ...headers });
  delete output['content-encoding'];
  delete output['content-length'];
  delete output['set-cookie'];
  return output;
}

async function handleProxyResponse(proxyRes, req, res, config, cache) {
  const chunks = [];
  let totalBytes = 0;
  let tooLarge = false;

  proxyRes.on('data', (chunk) => {
    totalBytes += chunk.length;
    if (totalBytes > config.maxBodyBytes) {
      tooLarge = true;
      proxyRes.destroy(new Error('Réponse trop volumineuse.'));
      return;
    }
    chunks.push(chunk);
  });

  proxyRes.on('end', async () => {
    if (tooLarge || res.headersSent) return;

    const statusCode = proxyRes.statusCode || 502;
    let headers = prepareResponseHeaders(proxyRes, req, config);
    let body = Buffer.concat(chunks);

    if (isHtmlResponse(headers)) {
      try {
        body = await decompressBody(body, proxyRes.headers['content-encoding']);
        headers = prepareResponseHeaders(proxyRes, req, config);
      } catch (error) {
        res.status(502).json({
          ok: false,
          error: `Impossible de décompresser la réponse HTML : ${error.message}`
        });
        return;
      }

      if (body.length > config.maxHtmlBytes) {
        res.status(502).json({
          ok: false,
          error: `La page HTML dépasse la limite configurée (${config.maxHtmlBytes} octets).`
        });
        return;
      }

      let html = body.toString('utf8');
      html = rewriteHtml(html, {
        targetUrl: req.targetUrl,
        proxyRoot: config.proxyRoot,
        publicBaseUrl: config.publicBaseUrl
      });

      body = Buffer.from(html, 'utf8');
      headers['content-type'] = headers['content-type'] || 'text/html; charset=utf-8';
      headers['content-length'] = body.length;
    } else {
      headers['content-length'] = body.length;
    }

    if (cache.canCache(req, req.targetUrl, statusCode, headers)) {
      cache.set(req.proxyCacheKey, {
        statusCode,
        headers: cacheHeadersForStorage(headers),
        body,
        cachedAt: new Date().toISOString()
      });
    }

    res.status(statusCode);
    res.setHeader('x-proxy-cache', 'MISS');
    Object.entries(headers).forEach(([key, value]) => {
      res.setHeader(key, value);
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    res.end(body);
  });

  proxyRes.on('error', (error) => {
    if (res.headersSent) {
      res.destroy(error);
      return;
    }

    res.status(502).json({
      ok: false,
      error: `Erreur pendant la lecture de la réponse distante : ${error.message}`
    });
  });
}

function homePage(req) {
  const examples = [
    '/https/google.com/',
    '/https/www.wikipedia.org/',
    '/https://example.com/',
    '/http://neverssl.com/'
  ];

  return `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Proxy Web Professionnel</title>
  <style>
    :root { color-scheme: dark; font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: radial-gradient(circle at top, #1e3a8a, #020617 55%); color: #e5e7eb; }
    main { width: min(920px, calc(100vw - 32px)); padding: 32px; border: 1px solid rgba(148, 163, 184, .25); border-radius: 24px; background: rgba(15, 23, 42, .82); box-shadow: 0 24px 80px rgba(0,0,0,.45); }
    h1 { margin: 0 0 12px; font-size: clamp(2rem, 6vw, 4rem); }
    p { color: #cbd5e1; line-height: 1.6; }
    form { display: grid; grid-template-columns: 1fr auto; gap: 12px; margin-top: 24px; }
    input { min-width: 0; padding: 16px 18px; border-radius: 14px; border: 1px solid #334155; background: #020617; color: #f8fafc; font-size: 1rem; }
    button { padding: 16px 22px; border: 0; border-radius: 14px; background: #2563eb; color: white; font-weight: 700; cursor: pointer; }
    code { color: #93c5fd; background: rgba(37, 99, 235, .14); padding: 2px 6px; border-radius: 8px; }
    ul { color: #cbd5e1; }
    @media (max-width: 720px) { form { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
  <main>
    <h1>Proxy Web Professionnel</h1>
    <p>Naviguez sur le web via ce Space en ajoutant le protocole et le domaine directement dans l’URL du proxy.</p>
    <form id="proxy-form">
      <input id="target-url" name="url" type="url" inputmode="url" placeholder="https://google.com" required>
      <button type="submit">Ouvrir</button>
    </form>
    <p>Exemples : ${examples.map((example) => `<code>${escapeHtml(example)}</code>`).join(' ')}</p>
    <ul>
      <li>Réécriture des liens, formulaires, scripts, images, iframes, CSS et meta refresh.</li>
      <li>Cache GET/HEAD, compression désactivée côté cible, cookies réécrits et journaux HTTP.</li>
      <li>Assistant CAPTCHA manuel injecté dans les pages, avec API optionnelle pour 2captcha.</li>
      <li>Sécurité : refus de localhost, IP privées et domaines résolvant vers des réseaux internes.</li>
    </ul>
  </main>
  <script>
    const form = document.getElementById('proxy-form');
    const input = document.getElementById('target-url');
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      let value = input.value.trim();
      if (!value) return;
      if (!/^https?:\/\//i.test(value)) value = 'https://' + value;
      try {
        const url = new URL(value);
        const path = (url.pathname === '/' ? '' : url.pathname) + url.search + url.hash;
        window.location.href = '/' + url.protocol.replace(':', '') + '/' + url.host + path;
      } catch (error) {
        alert('URL invalide : ' + error.message);
      }
    });
  </script>
</body>
</html>`;
}

function createProxyRouter(config) {
  const router = express.Router();
  const cache = new ProxyCache(config.cacheTtlSeconds);

  router.get('/', (_req, res) => {
    res.type('html').send(homePage(_req));
  });

  router.get('/healthz', (_req, res) => {
    res.json({ ok: true, service: 'web-proxy-professionnel' });
  });

  router.get('/api/info', (req, res) => {
    res.json({
      ok: true,
      proxyRoot: config.proxyRoot,
      cacheTtlSeconds: config.cacheTtlSeconds,
      captchaProvider: config.captcha.provider,
      example: `${req.protocol}://${req.get('host')}/https/google.com/`
    });
  });

  router.post('/api/captcha/solve', async (req, res) => {
    try {
      const result = await solveCaptcha({
        provider: config.captcha.provider,
        apiKey: config.captcha.twoCaptchaApiKey,
        pageUrl: req.body.pageUrl,
        sitekey: req.body.sitekey,
        type: req.body.type || 'recaptcha',
        version: req.body.version,
        invisible: req.body.invisible,
        action: req.body.action,
        dataS: req.body.dataS
      });

      res.json({ ok: true, result });
    } catch (error) {
      res.status(503).json({ ok: false, error: error.message });
    }
  });

  const proxy = createProxyMiddleware({
    target: 'http://127.0.0.1',
    changeOrigin: true,
    followRedirects: true,
    selfHandleResponse: true,
    ws: false,
    router: (req) => req.proxyTarget,
    pathRewrite: (_path, req) => req.proxyPath,
    on: {
      proxyReq: prepareProxyRequest,
      proxyRes: (proxyRes, req, res) => handleProxyResponse(proxyRes, req, res, config, cache),
      error: (error, req, res) => {
        if (res.headersSent) {
          res.destroy(error);
          return;
        }

        res.status(502).json({
          ok: false,
          error: `Erreur proxy : ${error.message}`
        });
      }
    }
  });

  router.all('*', async (req, res, next) => {
    const parsed = parseProxyRequest(req.originalUrl || req.url, config.proxyRoot);

    if (!parsed.ok) {
      res.status(400).json({ ok: false, error: parsed.error });
      return;
    }

    try {
      await assertSafeTarget(parsed.targetUrl, config);
    } catch (error) {
      res.status(403).json({ ok: false, error: error.message });
      return;
    }

    const cacheKey = cache.makeKey(req, parsed.targetUrl);
    const cached = cache.get(cacheKey);
    if (cached) {
      sendCachedResponse(req, res, cached);
      return;
    }

    req.targetUrl = parsed.targetUrl;
    req.proxyTarget = parsed.targetUrl.origin;
    req.proxyPath = parsed.proxyPath;
    req.proxyCacheKey = cacheKey;

    proxy(req, res, next);
  });

  return router;
}

module.exports = {
  createProxyRouter
};