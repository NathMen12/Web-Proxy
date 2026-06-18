const crypto = require('crypto');
const NodeCache = require('node-cache');

const CACHEABLE_METHODS = new Set(['GET', 'HEAD']);
const CACHEABLE_CONTENT_TYPES = [
  'text/html',
  'text/css',
  'application/javascript',
  'application/x-javascript',
  'text/javascript',
  'application/json',
  'image/',
  'font/',
  'application/font',
  'application/vnd.ms-fontobject'
];

class ProxyCache {
  constructor(ttlSeconds = 300) {
    this.ttlSeconds = ttlSeconds;
    this.cache = new NodeCache({
      stdTTL: ttlSeconds,
      checkperiod: Math.min(60, Math.max(10, Math.floor(ttlSeconds / 5))),
      useClones: false,
      maxKeys: 1000
    });
  }

  makeKey(req, targetUrl) {
    const material = JSON.stringify({
      method: req.method,
      url: targetUrl.href,
      acceptLanguage: req.headers['accept-language'] || '',
      userAgent: req.headers['user-agent'] || ''
    });

    return crypto.createHash('sha256').update(material).digest('hex');
  }

  canCache(req, targetUrl, statusCode, headers) {
    if (this.ttlSeconds <= 0) return false;
    if (!CACHEABLE_METHODS.has(req.method)) return false;
    if (statusCode !== 200) return false;
    if (req.headers.cookie || req.headers.authorization) return false;

    const cacheControl = (headers['cache-control'] || '').toLowerCase();
    const pragma = (headers['pragma'] || '').toLowerCase();
    if (cacheControl.includes('no-store') || cacheControl.includes('private')) return false;
    if (pragma.includes('no-cache')) return false;
    if ((headers['vary'] || '').includes('*')) return false;

    const contentType = String(headers['content-type'] || '').toLowerCase();
    return CACHEABLE_CONTENT_TYPES.some((type) => contentType.startsWith(type));
  }

  get(key) {
    return this.cache.get(key);
  }

  set(key, value) {
    this.cache.set(key, value);
  }
}

module.exports = {
  ProxyCache
};