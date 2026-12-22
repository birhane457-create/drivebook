'use strict';

const express = require('express');
const router = express.Router();

// Retire the legacy arbitrary-phone lookup. Dedicated-line identity now comes
// from the authenticated Vapi event and is resolved by DriveBook PostgreSQL.
router.get('/lookup', (_req, res) => {
  return res.status(410).json({
    error: 'This instructor lookup is deprecated.',
    replacement: 'Use the authenticated Vapi receptionist line lookup.',
  });
});

module.exports = router;
