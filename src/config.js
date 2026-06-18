require('dotenv').config();

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

module.exports = {
  host: process.env.HOST || '0.0.0.0',
  port: positiveInt(process.env.PORT || process.env.PROXY_PORT, 8080),

  // Racine du proxy. Laissez '/' pour des URL comme /https/google.com/.
  // Exemple avec '/proxy' : /proxy/https/google.com/
  proxyRoot: process.env.PROXY_ROOT || '/',

  // URL publique du Space, utile si vous servez le proxy derrière un reverse proxy.
  publicBaseUrl: process.env.PUBLIC_BASE_URL || '',

  cacheTtlSeconds: positiveInt(process.env.CACHE_TTL_SECONDS, 300),
  maxBodyBytes: positiveInt(process.env.MAX_BODY_BYTES, 20 * 1024 * 1024),
  maxHtmlBytes: positiveInt(process.env.MAX_HTML_BYTES, 5 * 1024 * 1024),

  // Désactivez uniquement si vous exécutez ce proxy dans un environnement totalement isolé.
  allowPrivateTargets: process.env.ALLOW_PRIVATE_TARGETS === 'true',

  captcha: {
    // Valeurs supportées : 'manual' ou '2captcha'.
    provider: process.env.CAPTCHA_PROVIDER || 'manual',
    twoCaptchaApiKey: process.env.TWO_CAPTCHA_API_KEY || ''
  }
};