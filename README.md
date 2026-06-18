# Proxy Web Professionnel — Node.js

Proxy web professionnel en Node.js/Express, pensé pour être déployé sur un **HuggingFace Space Docker**.

## Fonctionnalités

- Navigation web via des URL du type :
  - `/https/google.com/`
  - `/https/www.wikipedia.org/`
  - `/http://neverssl.com/`
- Réécriture automatique des liens, formulaires, scripts, images, iframes, CSS, `srcset`, `poster`, `data`, `base href` et `meta refresh`.
- Injection d’un script client pour réécrire certaines requêtes `fetch`/`XHR` et les clics générés dynamiquement.
- Cache en mémoire pour les réponses `GET`/`HEAD` publiques.
- Gestion des cookies avec réécriture du `Domain` et du `Path`.
- Refus des cibles dangereuses : `localhost`, IP privées, loopback, link-local, multicast, etc.
- Compression désactivée côté cible pour simplifier la réécriture HTML.
- Journalisation HTTP avec `morgan`.
- Page d’accueil avec barre de navigation.
- Assistant CAPTCHA manuel injecté dans les pages proxifiées.
- API CAPTCHA optionnelle compatible avec **2captcha** si vous configurez une clé.
- Dockerfile prêt pour HuggingFace Spaces, écoute sur le port `7860`.

## Installation locale

```bash
npm install
npm start
```

Puis ouvrez :

```text
http://localhost:8080/https/google.com/
```

ou simplement :

```text
http://localhost:8080/
```

## Variables d’environnement

Copiez `.env.example` vers `.env` si vous voulez personnaliser le comportement :

```bash
cp .env.example .env
```

Principales variables :

```env
PORT=7860
HOST=0.0.0.0
PROXY_ROOT=/
CACHE_TTL_SECONDS=300
MAX_BODY_BYTES=20971520
MAX_HTML_BYTES=5242880
ALLOW_PRIVATE_TARGETS=false
CAPTCHA_PROVIDER=manual
TRUST_PROXY=true
```

## CAPTCHA

Le mode par défaut est manuel. Un petit assistant est injecté dans les pages proxifiées. Il permet de coller un token `g-recaptcha-response` ou `hcaptcha-response` dans les champs visibles de la page.

Pour utiliser 2captcha :

```env
CAPTCHA_PROVIDER=2captcha
TWO_CAPTCHA_API_KEY=votre_cle
CAPTCHA_MAX_WAIT_MS=180000
CAPTCHA_POLL_INTERVAL_MS=5000
```

Endpoint API :

```bash
curl -X POST http://localhost:8080/api/captcha/solve \
  -H 'content-type: application/json' \
  -d '{
    "pageUrl": "https://example.com/page",
    "sitekey": "SITEKEY",
    "type": "recaptcha",
    "version": "v2",
    "invisible": false
  }'
```

## Déploiement HuggingFace Spaces

1. Créez un nouveau Space de type **Docker**.
2. Poussez ce dépôt dans le Space.
3. Le Dockerfile utilise :
   - `PORT=7860`
   - `HOST=0.0.0.0`
   - `PROXY_ROOT=/`
4. Démarrez le Space.

Exemples d’utilisation dans le Space :

```text
https://VOTRE_SPACE.hf.space/https/google.com/
https://VOTRE_SPACE.hf.space/https/www.wikipedia.org/
```

## Commandes utiles

```bash
npm run check
npm start
docker build -t web-proxy-professionnel .
docker run --rm -p 7860:7860 web-proxy-professionnel
```

## Sécurité

Ce proxy refuse par défaut les cibles pointant vers des réseaux internes. Cette protection limite les abus de type SSRF. Si vous devez tester dans un environnement isolé, vous pouvez définir :

```env
ALLOW_PRIVATE_TARGETS=true
```

Ne l’activez pas sur un Space public.

## Licence

MIT