'use strict';

const express = require('express');
const router  = express.Router();
// This local Prisma writer is retired. The DriveBook database is authoritative;
// Vapi booking creation goes through its trusted-line dispatcher to the public
// DriveBook booking service. Keep this route mounted only for a controlled 410.
router.post('/', (_req, res) => res.status(410).json({
  code: 'BOOKING_ROUTE_RETIRED',
  error: 'This local booking endpoint is retired. Use the DriveBook receptionist booking flow.',
}));

module.exports = router;
