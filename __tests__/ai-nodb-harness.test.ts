import { describe, expect, it } from 'vitest'
import * as http from 'node:http'
import * as https from 'node:https'
import * as net from 'node:net'
import * as dns from 'node:dns'
import * as childProcess from 'node:child_process'

const databaseEnvironmentNames = ['TEST_DATABASE_URL', 'DATABASE_URL', 'DIRECT_URL'] as const

describe('AI no-database test harness', () => {
  it('starts without database connection variables', () => {
    for (const name of databaseEnvironmentNames) {
      expect(process.env[name]?.trim() ?? '').toBe('')
    }
  })

  it('blocks fetch before any network request is made', async () => {
    await expect(fetch('https://external.invalid')).rejects.toMatchObject({
      code: 'ERR_AI_NODB_NETWORK_BLOCKED',
    })
  })

  it('blocks HTTP, HTTPS and direct TCP connection attempts', () => {
    expect(() => http.request('http://127.0.0.1:5432')).toThrow('Blocked unexpected network access')
    expect(() => https.request('https://external.invalid')).toThrow('Blocked unexpected network access')
    expect(() => net.connect({ host: '127.0.0.1', port: 5432 })).toThrow('Blocked unexpected network access')
    expect(() => dns.lookup('external.invalid', () => undefined)).toThrow('Blocked unexpected network access')
    expect(() => childProcess.spawn('node', ['-e', ''])).toThrow('Blocked unexpected network access')
  })
})
