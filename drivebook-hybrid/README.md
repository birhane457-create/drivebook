# DriveBook Voice Service (Express Microservice)

> **Phone lifecycle safety status:** the service rejects legacy direct booking, cancellation and rescheduling tools. The intended Vapi prompt is `VAPI_SYSTEM_PROMPT.md`; the local runtime proposal is `config/vapi-assistant-runtime.json`. Phone mutations stay disabled until the separately owned core confirmation API and durable storage exist and the Vapi configuration is separately approved and verified.

This is a minimal Express.js microservice for handling Twilio voice webhooks.

## What This Service Does

- Handles incoming Twilio voice calls
- Provides webhook endpoints for voice interactions
- Proxies AI booking and availability requests to the main DriveBook app
- Runs on Railway (not Vercel)

## What's Deployed

**Railway runs:** `npm start` → `node server.js`

**Endpoints served:**
- `GET /api/health` - Health check
- `POST /api/voice/incoming` - Twilio incoming call webhook
- `POST /api/voice/voicemail` - Twilio voicemail webhook
- `POST /api/bookings` - retired legacy local writer (410; no local booking or SMS write)
- `GET /api/instructor/lookup` - retired arbitrary-phone lookup (410)
- `GET /api/locations/validate` - proxied main app endpoint
- `GET /api/instructors/recommendations` - proxied main app endpoint
- `GET /api/instructors/search` - proxied main app endpoint
- `GET /api/packages` - proxied main app endpoint
- `GET /api/availability/slots` - proxied main app endpoint
- `POST /api/public/bookings/bulk` - proxied main app endpoint

## Important Notes

### ⚠️ Next.js Files Removed

This folder previously contained duplicate Next.js files (`app/`, `components/`, `lib/`, etc.) that were NOT used by Railway.

**They have been removed to avoid confusion.**

All Next.js API routes are now in the main app (`../`) which runs on Vercel.

### What Remains

```
drivebook-hybrid/
├── routes/          ✅ Express routes (used by server.js)
├── services/        ✅ Business logic
├── middleware/      ✅ Auth, logging
├── utils/           ✅ Config, logger
├── prisma/          ✅ Database schema (shared with main app)
├── server.js        ✅ Express server entry point
├── package.json     ✅ Dependencies
└── README.md        ✅ This file
```

### What Was Removed

```
❌ app/              (Next.js routes - moved to main app)
❌ components/       (React components - not used by Express)
❌ lib/              (Next.js utilities - not used by Express)
❌ types/            (TypeScript types - not used by Express)
❌ public/           (Static files - not served by Express)
❌ next.config.js    (Next.js config - not needed)
❌ tailwind.config.ts (Tailwind config - not needed)
❌ tsconfig.json     (TypeScript config - not needed)
❌ .vercelignore     (Vercel config - not needed)
❌ .prettierrc       (Prettier config - not needed)
❌ .eslintrc.json    (ESLint config - not needed)
❌ middleware.ts     (Next.js middleware - not needed)
```

## Architecture

### Before Cleanup
```
drivebook-hybrid/
├── server.js (Express)
├── routes/ (Express routes) ✅ Used
├── app/ (Next.js routes) ❌ NOT used
├── components/ (React) ❌ NOT used
└── ... (lots of unused Next.js files)
```

### After Cleanup
```
drivebook-hybrid/
├── server.js (Express) ✅ Used
├── routes/ (Express routes) ✅ Used
├── services/ ✅ Used
├── middleware/ ✅ Used
└── utils/ ✅ Used
```

## Main App vs Voice Service

### Main App (../) - Vercel
- Full Next.js application
- All web UI (admin, client, instructor portals)
- Next.js API routes (automatically served)
- Public website
- **URL:** https://drivebook.com.au

### Voice Service (this folder) - Railway
- Express.js microservice
- Twilio webhooks and voice integration
- Proxies `/api/*` AI booking and availability requests to the main app
- No public web UI
- Minimal AI-facing API surface
- **URL:** https://drivebook-production-12ab.up.railway.app

## Development

### Run Locally
```bash
npm install
npm run dev
```

### Deploy to Railway
Railway automatically deploys when you push to the repository.

### Environment Variables
See `.env.example` for required environment variables.

## API Routes

All AI voice API routes are now in the main app and are proxied through this hybrid service:
- `/api/locations/validate` - Main app (Vercel)
- `/api/instructors/recommendations` - Main app (Vercel)
- `/api/instructors/search` - Main app (Vercel)
- `/api/packages` - Main app (Vercel)
- `/api/availability/slots` - Main app (Vercel)
- `/api/availability` - Main app (Vercel)
- `/api/public/bookings/bulk` - Main app (Vercel)
- `/api/bookings/lookup` - the Railway compatibility path returns 410; the Vapi dispatcher calls DriveBook directly with server-resolved provider scope and purpose-matched customer proof.
- `/api/verifications/otp` - Main app (Vercel)
- `/api/verifications/otp/confirm` - Main app (Vercel)
- `/api/public/bookings/{bookingId}/cancel` - Main app (Vercel)
- `/api/public/bookings/{bookingId}/reschedule` - Main app (Vercel)
- `/api/voice/instructors/lookup` - Main app (Vercel)

See `openapi.yaml` for the full API contract.

This service only handles Twilio webhooks.

## Questions?

If you need to add new API routes for the AI voice service, add them to the **main app** (`../app/api/`), not here.

This service should remain minimal and focused on Twilio webhooks only.

---

**Last Updated:** March 6, 2026  
**Cleanup:** Removed unused Next.js files to avoid confusion
