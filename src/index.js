require('dotenv').config();

const express = require('express');
const morgan = require('morgan');
const config = require('./config');
const { createProxyRouter } = require('./proxy');

const app = express();

app.set('trust proxy', process.env.TRUST_PROXY === 'true');
app.disable('x-powered-by');

app.use(morgan(process.env.LOG_FORMAT || 'combined'));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: false }));

app.get('/robots.txt', (_req, res) => {
  res.type('text').send('User-agent: *\nDisallow: /\n');
});

app.use(config.proxyRoot, createProxyRouter(config));

app.use((req, res) => {
  res.status(404).json({ ok: false, error: 'Route introuvable.' });
});

app.use((error, _req, res, _next) => {
  console.error(error);

  if (res.headersSent) {
    _req.socket.destroy(error);
    return;
  }

  res.status(500).json({
    ok: false,
    error: 'Erreur interne du serveur.'
  });
});

app.listen(config.port, config.host, () => {
  console.log(`Proxy Web Professionnel démarré sur http://${config.host}:${config.port}`);
  console.log(`Racine proxy : ${config.proxyRoot || '/'}`);
  console.log(`Exemple : /https/google.com/`);
});