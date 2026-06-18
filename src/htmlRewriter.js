const cheerio = require('cheerio');
const { buildProxyUrl, normalizeProxyRoot } = require('./urlUtils');

const SCRIPT_ID = '__web_proxy_client__';
const CAPTCHA_HELPER_ID = '__web_proxy_captcha_helper__';
const SUPPORTED_PROTOCOLS = new Set(['http:', 'https:']);

function shouldProxyUrl(value, resolutionUrl) {
  if (!value) return false;
  try {
    const absolute = new URL(value, resolutionUrl);
    return SUPPORTED_PROTOCOLS.has(absolute.protocol);
  } catch {
    return false;
  }
}

function toProxyUrl(value, targetUrl, proxyRoot) {
  try {
    const absolute = new URL(value, targetUrl.href);
    if (!SUPPORTED_PROTOCOLS.has(absolute.protocol)) return value;
    return buildProxyUrl(absolute, proxyRoot);
  } catch {
    return value;
  }
}

function rewriteSrcset(value, targetUrl, proxyRoot) {
  if (!value) return value;

  return value
    .split(',')
    .map((candidate) => {
      const parts = candidate.trim().split(/\s+/);
      if (!parts.length) return candidate;
      parts[0] = toProxyUrl(parts[0], targetUrl, proxyRoot);
      return parts.join(' ');
    })
    .join(', ');
}

function rewriteCssUrls(css, targetUrl, proxyRoot) {
  if (!css) return css;

  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (match, _quote, url) => {
    if (!shouldProxyUrl(url, targetUrl.href)) return match;
    return `url(${toProxyUrl(url, targetUrl, proxyRoot)})`;
  });
}

function rewriteMetaRefresh($, targetUrl, proxyRoot) {
  $('meta[http-equiv="refresh" i]').each((_index, element) => {
    const content = $(element).attr('content') || '';
    const match = content.match(/url\s*=\s*(['"]?)([^'";]+)\1/i);
    if (!match) return;

    const originalUrl = match[2].trim();
    if (shouldProxyUrl(originalUrl, targetUrl.href)) {
      $(element).attr('content', `0;url=${toProxyUrl(originalUrl, targetUrl, proxyRoot)}`);
    }
  });
}

function createClientScript({ proxyRoot, targetUrl }) {
  const root = normalizeProxyRoot(proxyRoot);
  const currentTarget = targetUrl.href;

  return `
<script id="${SCRIPT_ID}" data-proxy-root="${root}" data-current-target="${currentTarget}">
(function () {
  if (window.__WEB_PROXY_CLIENT__) return;
  window.__WEB_PROXY_CLIENT__ = true;

  var root = document.currentScript && document.currentScript.getAttribute('data-proxy-root') || '';
  var currentTarget = document.currentScript && document.currentScript.getAttribute('data-current-target') || window.location.href;

  function normalizeRoot(value) {
    value = value || '';
    if (value === '/') return '';
    value = value.charAt(0) === '/' ? value : '/' + value;
    return value.replace(/\/+$/, '');
  }

  function isProxyUrl(value) {
    if (typeof value !== 'string') return false;
    var normalized = normalizeRoot(root);
    return value === normalized || value.indexOf(normalized + '/') === 0 || value.charAt(0) === '/';
  }

  function buildProxyUrl(url) {
    var pathname = url.pathname === '/' ? '' : url.pathname;
    return normalizeRoot(root) + '/' + url.protocol.replace(':', '') + '/' + url.host + pathname + url.search + url.hash;
  }

  function proxyUrl(value) {
    if (typeof value !== 'string') return value;
    if (!value) return value;
    if (isProxyUrl(value)) return value;

    try {
      var absolute = new URL(value, currentTarget);
      if (absolute.origin === window.location.origin) {
        return absolute.pathname + absolute.search + absolute.hash;
      }
      if (absolute.protocol !== 'http:' && absolute.protocol !== 'https:') return value;
      return buildProxyUrl(absolute);
    } catch (error) {
      return value;
    }
  }

  function rewriteElementAttributes(element) {
    var attributes = ['href', 'src', 'action', 'poster', 'data'];
    attributes.forEach(function (name) {
      if (!element.getAttribute) return;
      var value = element.getAttribute(name);
      if (value && !isProxyUrl(value)) {
        var next = proxyUrl(value);
        if (next !== value) element.setAttribute(name, next);
      }
    });

    if (element.getAttribute && element.hasAttribute('srcset')) {
      var srcset = element.getAttribute('srcset');
      var nextSrcset = srcset.split(',').map(function (part) {
        var tokens = part.trim().split(/\s+/);
        if (!tokens.length) return part;
        tokens[0] = proxyUrl(tokens[0]);
        return tokens.join(' ');
      }).join(', ');
      if (nextSrcset !== srcset) element.setAttribute('srcset', nextSrcset);
    }
  }

  function rewriteDocument() {
    Array.prototype.slice.call(document.querySelectorAll('a[href], area[href], form[action], iframe[src], frame[src], script[src], link[href], img[src], img[srcset], source[src], source[srcset], video[src], video[poster], audio[src], track[src], object[data], embed[src], base[href]')).forEach(rewriteElementAttributes);

    Array.prototype.slice.call(document.querySelectorAll('meta[http-equiv="refresh" i]')).forEach(function (meta) {
      var content = meta.getAttribute('content') || '';
      var lowerContent = content.toLowerCase();
      var urlIndex = lowerContent.indexOf('url=');
      if (urlIndex === -1) return;

      var originalMetaUrl = content.slice(urlIndex + 4).trim();
      if ((originalMetaUrl[0] === '"' || originalMetaUrl[0] === "'") && originalMetaUrl[originalMetaUrl.length - 1] === originalMetaUrl[0]) {
        originalMetaUrl = originalMetaUrl.slice(1, -1);
      }

      var next = proxyUrl(originalMetaUrl);
      if (next !== originalMetaUrl) {
        meta.setAttribute('content', '0;url=' + next);
      }
    });
  }

  if (window.fetch) {
    var originalFetch = window.fetch;
    window.fetch = function (input, init) {
      if (typeof input === 'string') {
        input = proxyUrl(input);
      }
      return originalFetch.apply(this, arguments);
    };
  }

  if (window.XMLHttpRequest) {
    var originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      if (typeof url === 'string') {
        arguments[1] = proxyUrl(url);
      }
      return originalOpen.apply(this, arguments);
    };
  }

  document.addEventListener('click', function (event) {
    var anchor = event.target && event.target.closest && event.target.closest('a[href]');
    if (!anchor) return;

    var href = anchor.getAttribute('href');
    if (!href || isProxyUrl(href)) return;

    var target = href;
    try {
      target = proxyUrl(href);
    } catch (error) {
      return;
    }

    if (target && target !== href) {
      event.preventDefault();
      window.location.href = target;
    }
  }, true);

  document.addEventListener('DOMContentLoaded', rewriteDocument);
  rewriteDocument();

  function injectCaptchaHelper() {
    if (document.getElementById('${CAPTCHA_HELPER_ID}')) return;

    var panel = document.createElement('div');
    panel.id = '${CAPTCHA_HELPER_ID}';
    panel.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;width:320px;max-width:calc(100vw - 32px);background:#111827;color:#fff;border:1px solid #374151;border-radius:12px;padding:12px;font-family:Arial,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.35);';
    panel.innerHTML = '<strong style="display:block;margin-bottom:8px;">Assistant CAPTCHA</strong><div style="font-size:12px;line-height:1.35;margin-bottom:8px;color:#d1d5db;">Collez ici un token g-recaptcha-response ou hcaptcha-response, puis injectez-le dans les champs visibles de la page.</div><textarea id="__web_proxy_captcha_token__" placeholder="Collez le token CAPTCHA..." style="width:100%;min-height:70px;box-sizing:border-box;border:1px solid #4b5563;border-radius:8px;padding:8px;background:#030712;color:#fff;"></textarea><button id="__web_proxy_captcha_inject__" style="margin-top:8px;width:100%;border:0;border-radius:8px;padding:8px;background:#2563eb;color:#fff;font-weight:bold;cursor:pointer;">Injecter le token</button><button id="__web_proxy_captcha_hide__" style="margin-top:6px;width:100%;border:0;border-radius:8px;padding:6px;background:transparent;color:#cbd5e1;cursor:pointer;">Masquer</button>';
    document.body.appendChild(panel);

    document.getElementById('__web_proxy_captcha_inject__').addEventListener('click', function () {
      var token = document.getElementById('__web_proxy_captcha_token__').value.trim();
      if (!token) return;

      var fields = Array.prototype.slice.call(document.querySelectorAll('textarea,input')).filter(function (field) {
        var name = (field.getAttribute('name') || '').toLowerCase();
        return name.indexOf('g-recaptcha-response') !== -1 || name.indexOf('hcaptcha-response') !== -1;
      });

      fields.forEach(function (field) {
        field.value = token;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
      });

      window.dispatchEvent(new CustomEvent('web-proxy-captcha-token', { detail: { token: token, count: fields.length } }));
    });

    document.getElementById('__web_proxy_captcha_hide__').addEventListener('click', function () {
      panel.remove();
    });
  }

  if (document.body) {
    injectCaptchaHelper();
  } else {
    document.addEventListener('DOMContentLoaded', injectCaptchaHelper, { once: true });
  }
})();
</script>`;
}

function injectClientScript($, options) {
  const scriptHtml = createClientScript(options);

  if ($('head').length) {
    $('head').append(scriptHtml);
  } else if ($('body').length) {
    $('body').prepend(scriptHtml);
  } else {
    $.root().append(scriptHtml);
  }
}

function rewriteHtml(html, options = {}) {
  const { targetUrl, proxyRoot = '/' } = options;
  const $ = cheerio.load(html, { decodeEntities: false });
  let resolutionUrl = targetUrl.href;

  $('base[href]').each((_index, element) => {
    const baseHref = $(element).attr('href');
    if (!baseHref) return;

    try {
      const absolute = new URL(baseHref, targetUrl.href);
      if (SUPPORTED_PROTOCOLS.has(absolute.protocol)) {
        $(element).attr('href', buildProxyUrl(absolute, proxyRoot));
        resolutionUrl = absolute.href;
      }
    } catch {
      // Ignore les balises base invalides.
    }
  });

  const rewriteUrlAttribute = (element, attributeName, value) => {
    if (!value) return;
    if (!shouldProxyUrl(value, resolutionUrl)) return;
    $(element).attr(attributeName, toProxyUrl(value, targetUrl, proxyRoot));
  };

  $('a[href], area[href], form[action], iframe[src], frame[src], script[src], link[href], img[src], video[src], video[poster], audio[src], track[src], object[data], embed[src]').each((_index, element) => {
    ['href', 'src', 'action', 'poster', 'data'].forEach((attributeName) => {
      const value = $(element).attr(attributeName);
      if (value !== undefined) rewriteUrlAttribute(element, attributeName, value);
    });
  });

  $('img[srcset], source[srcset]').each((_index, element) => {
    const value = $(element).attr('srcset');
    if (value) {
      $(element).attr('srcset', rewriteSrcset(value, targetUrl, proxyRoot));
    }
  });

  $('style').each((_index, element) => {
    const css = $(element).html() || '';
    $(element).html(rewriteCssUrls(css, targetUrl, proxyRoot));
  });

  $('link[rel="stylesheet" i][href]').each((_index, element) => {
    const href = $(element).attr('href');
    if (href && shouldProxyUrl(href, resolutionUrl)) {
      $(element).attr('href', toProxyUrl(href, targetUrl, proxyRoot));
    }
  });

  rewriteMetaRefresh($, targetUrl, proxyRoot);
  injectClientScript($, { targetUrl, proxyRoot });

  return $.html();
}

module.exports = {
  rewriteHtml,
  rewriteCssUrls,
  rewriteSrcset,
  shouldProxyUrl
};