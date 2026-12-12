import { createECDH } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const file = resolve(process.argv[2] || process.env.SATURA_RELAY_VAPID_FILE || 'data/vapid.json')
if (!existsSync(file)) {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const key = ecdh.getPrivateKey()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ private: Buffer.concat([Buffer.alloc(32 - key.length), key]).toString('base64url') }), { mode: 0o600 })
  console.log(`made the notification key ${file}`)
}
