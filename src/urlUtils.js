const dns = require('dns').promises;
const net = require('net');
const ipaddr = require('ipaddr.js');

const SUPPORTED_PROTOCOLS = new Set(['http:', 'https:']);

function normalizeProxyRoot(root) {
  if (!root || root === '/') return '';
  const normalized = root.startsWith('/') ? root : `/${root}`;
  return normalized.replace(/\/+$/, '');
}

function stripProxyRoot(requestPath, proxyRoot) {
  const root = normalizeProxyRoot(proxyRoot);
  let path = requestPath || '/';

  if (root && path.startsWith(root)) {
    path = path.slice(root.length) || '/';
  }

  return path;
}

function parseProxyRequest(requestPath, proxyRoot) {
  const withoutRoot = stripProxyRoot(requestPath, proxyRoot);
  const trimmed = withoutRoot.replace(/^\/+/, '');

  if (!trimmed) {
    return { ok: false, error: 'URL cible manquante. Exemple : /https/google.com/' };
  }

  let protocol = '';
  let rest = '';

  const fullUrlMatch = trimmed.match(/^([a-z][a-z0-9+.-]*):\/\/(.+)$/i);
  if (fullUrlMatch) {
    protocol = fullUrlMatch[1].toLowerCase();
    rest = fullUrlMatch[2];
  } else {
    const firstSlash = trimmed.indexOf('/');
    if (firstSlash === -1) {
      protocol = trimmed.toLowerCase();
      rest = '';
    } else {
      protocol = trimmed.slice(0, firstSlash).toLowerCase();
      rest = trimmed.slice(firstSlash + 1);
    }
  }

  if (!SUPPORTED_PROTOCOLS.has(`${protocol}:`)) {
    return {
      ok: false,
      error: `Protocole non supporté : ${protocol}. Utilisez http ou https.`
    };
  }

  if (!rest) {
    return { ok: false, error: 'Nom de domaine manquant.' };
  }

  const firstPathSlash = rest.indexOf('/');
  const authority = firstPathSlash === -1 ? rest : rest.slice(0, firstPathSlash);
  let path = firstPathSlash === -1 ? '/' : rest.slice(firstPathSlash);

  if (!path.startsWith('/')) {
    path = `/${path}`;
  }

  try {
    const targetUrl = new URL(`${protocol}://${authority}${path}`);
    if (!SUPPORTED_PROTOCOLS.has(targetUrl.protocol)) {
      return { ok: false, error: 'Protocole non supporté.' };
    }

    return {
      ok: true,
      protocol: targetUrl.protocol,
      targetUrl,
      proxyPath: `${targetUrl.pathname}${targetUrl.search}`,
      proxyRoot: normalizeProxyRoot(proxyRoot)
    };
  } catch (error) {
    return { ok: false, error: `URL cible invalide : ${error.message}` };
  }
}

function buildProxyUrl(targetUrl, proxyRoot = '/') {
  const root = normalizeProxyRoot(proxyRoot);
  const protocol = targetUrl.protocol.replace(':', '');
  const pathname = targetUrl.pathname === '/' ? '' : targetUrl.pathname;
  return `${root}/${protocol}/${targetUrl.host}${pathname}${targetUrl.search}${targetUrl.hash}`;
}

function buildProxyPath(targetUrl, proxyRoot = '/') {
  const root = normalizeProxyRoot(proxyRoot);
  const protocol = targetUrl.protocol.replace(':', '');
  return `${root}/${protocol}/${targetUrl.host}${targetUrl.pathname}${targetUrl.search}`;
}

function isBlockedIp(ip) {
  try {
    const addr = ipaddr.parse(ip);
    const range = addr.range();
    return [
      'private',
      'loopback',
      'linkLocal',
      'carrierGradeNat',
      'reserved',
      'unspecified',
      'multicast'
    ].includes(range);
  } catch {
    return false;
  }
}

function isLocalHost(hostname) {
  const normalized = hostname.toLowerCase();
  return normalized === 'localhost' || normalized.endsWith('.localhost');
}

async function assertSafeTarget(targetUrl, config) {
  const hostname = targetUrl.hostname;

  if (isLocalHost(hostname)) {
    throw new Error('Les cibles localhost sont refusées par sécurité.');
  }

  if (net.isIP(hostname) && isBlockedIp(hostname)) {
    throw new Error('Les adresses IP privées, locales ou réservées sont refusées par sécurité.');
  }

  if (!config || config.allowPrivateTargets) {
    return;
  }

  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: false });
  } catch {
    throw new Error(`Impossible de résoudre le domaine : ${hostname}`);
  }

  if (addresses.some((entry) => isBlockedIp(entry.address))) {
    throw new Error(`Le domaine ${hostname} résout vers une adresse réseau refusée.`);
  }
}

function rewriteLocationHeader(location, targetUrl, proxyRoot = '/') {
  if (!location) return location;

  try {
    const absolute = new URL(location, targetUrl.href);
    if (!SUPPORTED_PROTOCOLS.has(absolute.protocol)) {
      return location;
    }
    return buildProxyUrl(absolute, proxyRoot);
  } catch {
    return location;
  }
}

function rewriteCookiePath(path = '/', targetUrl, proxyRoot = '/') {
  const root = normalizeProxyRoot(proxyRoot);
  const prefix = `${root}/${targetUrl.protocol.replace(':', '')}/${targetUrl.host}`;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${prefix}${normalizedPath}`;
}

function rewriteSetCookie(cookie, targetUrl, proxyRoot = '/') {
  if (!cookie) return cookie;

  return cookie
    .replace(/\s*Domain=[^;]+/gi, '')
    .replace(/\s*Secure(?=;|$)/gi, (match, _offset, _string) => {
      return match;
    })
    .replace(/;\s*Path=([^;]*)/i, (_match, path) => {
      return `; Path=${rewriteCookiePath(path || '/', targetUrl, proxyRoot)}`;
    });
}

module.exports = {
  SUPPORTED_PROTOCOLS,
  normalizeProxyRoot,
  stripProxyRoot,
  parseProxyRequest,
  buildProxyUrl,
  buildProxyPath,
  isBlockedIp,
  assertSafeTarget,
  rewriteLocationHeader,
  rewriteCookiePath,
  rewriteSetCookie
};
