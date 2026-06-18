const axios = require('axios');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeProvider(provider) {
  return String(provider || 'manual').toLowerCase().replace(/[_\s-]/g, '');
}

async function solveWithTwoCaptcha({ apiKey, pageUrl, sitekey, type = 'recaptcha', version, invisible, action, dataS }) {
  if (!apiKey) {
    throw new Error('TWO_CAPTCHA_API_KEY est manquante.');
  }

  if (!pageUrl || !sitekey) {
    throw new Error('pageUrl et sitekey sont obligatoires pour résoudre un CAPTCHA.');
  }

  const isHCaptcha = type.toLowerCase() === 'hcaptcha';
  const submitPayload = new URLSearchParams();
  submitPayload.set('key', apiKey);
  submitPayload.set('json', '1');

  if (isHCaptcha) {
    submitPayload.set('method', 'hcaptcha');
    submitPayload.set('sitekey', sitekey);
  } else {
    submitPayload.set('method', 'userrecaptcha');
    submitPayload.set('googlekey', sitekey);
  }

  submitPayload.set('pageurl', pageUrl);

  if (version) submitPayload.set('version', version);
  if (invisible) submitPayload.set('invisible', '1');
  if (action) submitPayload.set('action', action);
  if (dataS) submitPayload.set('data-s', dataS);

  const submit = await axios.post('https://2captcha.com/in.php', submitPayload.toString(), {
    headers: {
      'content-type': 'application/x-www-form-urlencoded'
    },
    timeout: 30000
  });

  if (!submit.data || submit.data.status !== 1 || !submit.data.request) {
    throw new Error(submit.data && submit.data.request ? submit.data.request : 'Échec de la soumission CAPTCHA.');
  }

  const captchaId = submit.data.request;
  const pollUrl = new URL('https://2captcha.com/res.php');
  pollUrl.searchParams.set('key', apiKey);
  pollUrl.searchParams.set('action', 'get');
  pollUrl.searchParams.set('id', captchaId);
  pollUrl.searchParams.set('json', '1');

  const startedAt = Date.now();
  const maxWaitMs = Number(process.env.CAPTCHA_MAX_WAIT_MS || 180000);

  while (Date.now() - startedAt < maxWaitMs) {
    const response = await axios.get(pollUrl.toString(), { timeout: 30000 });

    if (response.data && response.data.status === 1 && response.data.request) {
      return {
        provider: '2captcha',
        token: response.data.request,
        captchaId
      };
    }

    if (response.data && response.data.request && response.data.request !== 'CAPCHA_NOT_READY') {
      throw new Error(response.data.request);
    }

    await sleep(Number(process.env.CAPTCHA_POLL_INTERVAL_MS || 5000));
  }

  await axios.get('https://2captcha.com/res.php', {
    params: {
      key: apiKey,
      action: 'reportbad',
      id: captchaId,
      json: 1
    },
    timeout: 30000
  }).catch(() => {});

  throw new Error('Délai d’attente CAPTCHA dépassé.');
}

async function solveCaptcha(input) {
  const provider = normalizeProvider(input.provider || 'manual');

  if (provider === 'manual') {
    return {
      provider: 'manual',
      mode: 'assistant-client',
      message: 'Mode manuel : utilisez l’assistant CAPTCHA injecté dans les pages proxifiées pour coller un token dans les champs g-recaptcha-response/hcaptcha-response.'
    };
  }

  if (provider === '2captcha' || provider === 'twocaptcha') {
    return solveWithTwoCaptcha({
      apiKey: input.apiKey,
      pageUrl: input.pageUrl,
      sitekey: input.sitekey,
      type: input.type || 'recaptcha',
      version: input.version,
      invisible: input.invisible,
      action: input.action,
      dataS: input.dataS
    });
  }

  throw new Error(`Fournisseur CAPTCHA non supporté : ${input.provider}`);
}

module.exports = {
  solveCaptcha
};