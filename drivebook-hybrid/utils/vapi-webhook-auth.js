'use strict';

/** Create the webhook guard from an injected configuration (no service access). */
function createVerifyVapiSecret(config) {
  return function verifyVapiSecret(req, res, next) {
    if (req.path === '/api/health') return next();

    const secret = config.VAPI_WEBHOOK_SECRET;
    if (typeof secret !== 'string' || secret.trim().length === 0) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const provided = req.headers['x-vapi-secret'] || (() => {
      const authorization = req.headers['authorization'] || '';
      return authorization.startsWith('Bearer ') ? authorization.slice(7) : null;
    })();

    if (!provided || provided !== secret) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    return next();
  };
}

module.exports = { createVerifyVapiSecret };
