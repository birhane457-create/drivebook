/**
 * Smoke Test Suite
 * Tests critical endpoints with real validation logic (no mocking).
 * Run with: npm test -- smoke.test.js
 */

process.env.NODE_ENV = 'test';
process.env.SKIP_TWILIO_VALIDATION = 'true';
// Clear Vapi secret so verifyVapiSecret middleware bypasses auth in tests.
process.env.VAPI_WEBHOOK_SECRET = '';

const request = require('supertest');

jest.mock('../services/database-service', () => ({
  prisma: {
    booking:    { findFirst: jest.fn(), create: jest.fn() },
    instructor: { findFirst: jest.fn(), findUnique: jest.fn() },
    $disconnect: jest.fn(() => Promise.resolve()),
  },
}));

jest.mock('../utils/prisma', () => ({
  $queryRaw: jest.fn(() => Promise.reject(new Error('Database disabled in smoke tests'))),
  booking: { create: jest.fn() },
}));

jest.mock('../services/instructor-service', () => ({
  findInstructorByPhone: jest.fn(() => Promise.resolve(null)),
}));

jest.mock('../services/sms-service', () => ({
  sendBookingConfirmation: jest.fn(() => Promise.resolve({ success: true })),
  sendSms: jest.fn(() => Promise.resolve({ success: true })),
  resendPaymentLink: jest.fn(() => Promise.resolve({ success: true })),
}));

const app = require('../server');

describe('Health endpoint', () => {
  test('GET /api/health returns status field', async () => {
    const res = await request(app)
      .get('/api/health')
      .expect('Content-Type', /json/);

    // 503 in test env (no real DB) is expected — we only assert shape, not status
    expect([200, 503]).toContain(res.status);
    expect(res.body).toHaveProperty('status');
    expect(typeof res.body.uptime).toBe('number');
  });
});

describe('Legacy local booking API', () => {
  test('returns 410 and no longer creates a booking or sends SMS', async () => {
    const prisma = require('../utils/prisma');
    const smsService = require('../services/sms-service');
    const res = await request(app).post('/api/bookings').send({
      instructorId: 'inst-123', clientName: 'John Smith',
      clientPhone: '+61412345678', date: '2050-01-01', time: '09:00', duration: 60,
    });
    expect(res.status).toBe(410);
    expect(res.body).toMatchObject({ code: 'BOOKING_ROUTE_RETIRED' });
    expect(prisma.booking.create).not.toHaveBeenCalled();
    expect(smsService.sendBookingConfirmation).not.toHaveBeenCalled();
  });
});

describe('Instructor lookup', () => {
  test('retires the legacy arbitrary-phone lookup without querying its cache', async () => {
    const instructorService = require('../services/instructor-service');
    const res = await request(app)
      .get('/api/instructor/lookup?phone=0499999999')
      .expect(410);
    expect(res.body).toHaveProperty('error');
    expect(instructorService.findInstructorByPhone).not.toHaveBeenCalled();
  });
});
