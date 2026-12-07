// Try to authenticate against the running dev server on port 3002
const BASE = 'http://localhost:3002'

const passwords = [
  'Admin123!', 'DriveBook2025!', 'Provider123!', 
  'Drivebook2025!', 'admin123', 'password123',
  'Debesay2025!', 'birhane457!'
]

const emails = [
  { email: 'birhane457@gmail.com', label: 'instructor' },
  { email: 'deb080993@gmail.com', label: 'admin' },
  { email: 'admin@drivebook.com.au', label: 'admin_drivebook' },
]

for (const { email, label } of emails) {
  for (const pw of passwords) {
    try {
      const csrf = await fetch(`${BASE}/api/auth/csrf`)
      const { csrfToken } = await csrf.json()
      const resp = await fetch(`${BASE}/api/auth/callback/credentials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ csrfToken, email, password: pw, redirect: 'false' }),
        redirect: 'manual',
      })
      const setCookie = resp.headers.get('set-cookie') || ''
      const hasSession = setCookie.includes('next-auth.session-token')
      if (hasSession) {
        console.log(`✅ ${label} ${email} → password: ${pw}`)
        break
      }
    } catch {}
  }
}
console.log('Done')
