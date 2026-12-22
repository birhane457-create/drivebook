'use strict'

const { syncBuiltinESMExports } = require('node:module')

function blocked(operation) {
  return function aiNoDatabaseNetworkBlocked() {
    const error = new Error(`[AI no-database tests] Blocked unexpected network access through ${operation}.`)
    error.code = 'ERR_AI_NODB_NETWORK_BLOCKED'
    throw error
  }
}

for (const moduleName of ['node:http', 'node:https']) {
  const client = require(moduleName)
  client.request = blocked(`${moduleName}.request`)
  client.get = blocked(`${moduleName}.get`)
}

const net = require('node:net')
net.connect = blocked('node:net.connect')
net.createConnection = blocked('node:net.createConnection')

const tls = require('node:tls')
tls.connect = blocked('node:tls.connect')

const http2 = require('node:http2')
http2.connect = blocked('node:http2.connect')

const dns = require('node:dns')
for (const method of ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'reverse']) {
  if (typeof dns[method] === 'function') dns[method] = blocked(`node:dns.${method}`)
}
for (const method of ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'reverse']) {
  if (typeof dns.promises?.[method] === 'function') {
    dns.promises[method] = blocked(`node:dns.promises.${method}`)
  }
}

const childProcess = require('node:child_process')
for (const method of ['exec', 'execFile', 'execSync', 'execFileSync', 'fork', 'spawn', 'spawnSync']) {
  if (typeof childProcess[method] === 'function') {
    childProcess[method] = blocked(`node:child_process.${method}`)
  }
}

globalThis.fetch = async function aiNoDatabaseFetchBlocked() {
  throw Object.assign(
    new Error('[AI no-database tests] Blocked unexpected network access through fetch.'),
    { code: 'ERR_AI_NODB_NETWORK_BLOCKED' },
  )
}

if (typeof globalThis.WebSocket === 'function') {
  globalThis.WebSocket = class BlockedWebSocket {
    constructor() {
      const error = new Error('[AI no-database tests] Blocked unexpected WebSocket access.')
      error.code = 'ERR_AI_NODB_NETWORK_BLOCKED'
      throw error
    }
  }
}

syncBuiltinESMExports()
