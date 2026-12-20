import { createHash, timingSafeEqual } from 'node:crypto'
import * as http from 'node:http'
import { pipeline } from 'node:stream'
import { T } from '@start9labs/start-sdk'
import { sdk } from './sdk'
import { storeJson } from './fileModels/store.json'

const MAX_BODY_BYTES = 32 * 1024 * 1024
const UPSTREAM_TIMEOUT_MS = 60_000
// The StartOS HTTP/1.1 idle timeout falls between the hint and backend timeout.
const KEEP_ALIVE_HINT = 'timeout=55'
const SERVER_OPTIONS = {
  keepAliveTimeout: 65_000,
  headersTimeout: 15_000,
  requestTimeout: UPSTREAM_TIMEOUT_MS + 5_000,
  connectionsCheckingInterval: 5_000,
}
const MAX_CONNECTIONS = 512
const CLOSE = { connection: 'close' }
// One log line per burst of refusals: a scanner on a public address must not fill the log.
const REFUSAL_REPORT_INTERVAL_MS = 10 * 60_000
const SAFE_HEADER_NAME_RE = /^[a-z0-9-]+$/i
const BLOCKED_CORS_HEADERS = new Set(['authorization', 'cookie'])
const STRIPPED_REQUEST_HEADERS = new Set([
  'authorization',
  'connection',
  'cookie',
  'host',
  'keep-alive',
  'origin',
  'proxy-authenticate',
  'proxy-authorization',
  'referer',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])
const STRIPPED_RESPONSE_HEADERS = new Set([
  'access-control-allow-credentials',
  'access-control-allow-headers',
  'access-control-allow-methods',
  'access-control-allow-origin',
  'access-control-max-age',
  'cache-control',
  'connection',
  'keep-alive',
  'transfer-encoding',
])

export function tokenDigest(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest()
}

export function isAuthorizedPath(
  rawUrl: string | undefined,
  expectedDigest: Buffer | null,
): boolean {
  if (!expectedDigest || !rawUrl) return false
  const queryIdx = rawUrl.indexOf('?')
  const path = queryIdx === -1 ? rawUrl : rawUrl.slice(0, queryIdx)
  if (!path.startsWith('/')) return false
  const trimmed = path.endsWith('/') ? path.slice(1, -1) : path.slice(1)
  if (!trimmed || trimmed.includes('/')) return false
  return timingSafeEqual(tokenDigest(trimmed), expectedDigest)
}

function allowedCorsHeaders(requested: string | string[] | undefined): string {
  const names = new Set(['content-type', 'accept'])
  const raw = Array.isArray(requested) ? requested.join(',') : (requested ?? '')
  for (const part of raw.split(',')) {
    const name = part.trim().toLowerCase()
    if (
      name &&
      SAFE_HEADER_NAME_RE.test(name) &&
      !BLOCKED_CORS_HEADERS.has(name)
    ) {
      names.add(name)
    }
  }
  return [...names].join(', ')
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: Record<string, string>,
  extraHeaders: http.OutgoingHttpHeaders = {},
) {
  if (res.headersSent || res.writableEnded || res.destroyed) return
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(payload)
}

function sendText(
  res: http.ServerResponse,
  status: number,
  text: string,
  extraHeaders: http.OutgoingHttpHeaders = {},
) {
  if (res.headersSent || res.writableEnded || res.destroyed) return
  const payload = `${text}\n`
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(payload)
}

export async function runWalletRpcProxy({
  effects,
  listenPort,
  upstreamPort,
  unauthorizedHint,
  abort,
}: {
  effects: T.Effects
  listenPort: number
  upstreamPort: number
  /** Tells whoever reaches the address without a valid token where the full URL is. */
  unauthorizedHint: string
  abort: AbortSignal
}): Promise<void> {
  const tokens = storeJson.read((s) => s.walletRpcToken)
  const [osIp, initialToken] = await Promise.all([
    sdk.getOsIp(effects),
    tokens.once().catch(() => {
      throw new Error('Unable to read Wallet RPC token')
    }),
  ])
  if (abort.aborted) return

  const lifetime = new AbortController()
  const signal = AbortSignal.any([abort, lifetime.signal])
  let expectedDigest = initialToken ? tokenDigest(initialToken) : null
  const watcher = (async () => {
    try {
      for await (const token of tokens.watch(effects, signal)) {
        expectedDigest = token ? tokenDigest(token) : null
      }
    } catch {
      if (!signal.aborted) throw new Error('Unable to watch Wallet RPC token')
    } finally {
      expectedDigest = null
    }
  })()

  const agent = new http.Agent({
    keepAlive: true,
    maxSockets: 64,
  })

  // The count is the whole report. A refused path is never logged: it can be
  // the real token with one character wrong.
  let refusals = 0
  let lastRefusalReport = -Infinity
  const noteRefusal = () => {
    refusals++
    const now = performance.now()
    if (now - lastRefusalReport < REFUSAL_REPORT_INTERVAL_MS) return
    console.warn(
      `Wallet RPC refused ${refusals} request${refusals === 1 ? '' : 's'} without a valid token in the URL. The full URL is under Actions → Wallet RPC URL.`,
    )
    refusals = 0
    lastRefusalReport = now
  }

  const server = http.createServer(SERVER_OPTIONS, (req, res) => {
    // Trust the TLS marker only from the StartOS proxy.
    if (
      req.socket.remoteAddress !== osIp ||
      req.headers['x-forwarded-proto'] !== 'https'
    ) {
      req.resume()
      sendJson(res, 403, { error: 'HTTPS required' }, CLOSE)
      return
    }

    const authorized = isAuthorizedPath(req.url, expectedDigest)
    if (authorized && res.shouldKeepAlive)
      res.setHeader('Keep-Alive', KEEP_ALIVE_HINT)

    // A preflight carries no secret and is answered either way, so a browser
    // goes on to send the request and can read why it was refused.
    if (req.method === 'OPTIONS') {
      req.resume()
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'POST, OPTIONS',
        'access-control-allow-headers': allowedCorsHeaders(
          req.headers['access-control-request-headers'],
        ),
        'access-control-max-age': '600',
        'cache-control': 'no-store',
        ...(authorized ? {} : CLOSE),
      })
      res.end()
      return
    }

    if (!authorized) {
      req.resume()
      noteRefusal()
      const headers = { ...CLOSE, 'access-control-allow-origin': '*' }
      // A person who opens the bare address in a browser gets a sentence, not JSON.
      if (req.method === 'GET' || req.method === 'HEAD')
        sendText(res, 401, unauthorizedHint, headers)
      else
        sendJson(
          res,
          401,
          { error: 'Unauthorized', message: unauthorizedHint },
          headers,
        )
      return
    }

    if (req.method !== 'POST') {
      req.resume()
      sendJson(
        res,
        405,
        { error: 'Method Not Allowed' },
        {
          allow: 'POST, OPTIONS',
          'access-control-allow-origin': '*',
        },
      )
      return
    }

    const declaredLength = Number(req.headers['content-length'])
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
      req.resume()
      sendJson(
        res,
        413,
        { error: 'Payload Too Large' },
        { 'access-control-allow-origin': '*' },
      )
      return
    }

    const upstreamHeaders: http.OutgoingHttpHeaders = {
      host: `127.0.0.1:${upstreamPort}`,
    }
    for (const [key, value] of Object.entries(req.headers)) {
      const lower = key.toLowerCase()
      if (value === undefined || STRIPPED_REQUEST_HEADERS.has(lower)) continue
      if (lower.startsWith('proxy-')) continue
      upstreamHeaders[lower] = value
    }

    const upstreamReq = http.request(
      {
        host: '127.0.0.1',
        port: upstreamPort,
        path: '/',
        method: 'POST',
        headers: upstreamHeaders,
        agent,
        timeout: UPSTREAM_TIMEOUT_MS,
      },
      (upstreamRes) => {
        const responseHeaders: http.OutgoingHttpHeaders = {
          'access-control-allow-origin': '*',
          'cache-control': 'no-store',
        }
        for (const [key, value] of Object.entries(upstreamRes.headers)) {
          const lower = key.toLowerCase()
          if (value === undefined || STRIPPED_RESPONSE_HEADERS.has(lower))
            continue
          responseHeaders[lower] = value
        }
        res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders)
        pipeline(upstreamRes, res, () => {})
      },
    )

    upstreamReq.on('timeout', () => {
      upstreamReq.destroy(new Error('Upstream timeout'))
    })

    upstreamReq.on('error', () => {
      sendJson(
        res,
        502,
        { error: 'Bad Gateway' },
        { 'access-control-allow-origin': '*' },
      )
    })

    let receivedBytes = 0
    let abortedPayload = false
    req.on('data', (chunk: Buffer) => {
      receivedBytes += chunk.length
      if (receivedBytes > MAX_BODY_BYTES) {
        abortedPayload = true
        req.unpipe(upstreamReq)
        upstreamReq.destroy()
        req.resume()
        sendJson(
          res,
          413,
          { error: 'Payload Too Large' },
          { 'access-control-allow-origin': '*' },
        )
      }
    })

    req.on('error', () => {
      upstreamReq.destroy()
    })

    res.on('close', () => {
      if (!res.writableEnded && !abortedPayload) upstreamReq.destroy()
    })

    req.pipe(upstreamReq)
  })

  server.maxConnections = MAX_CONNECTIONS

  try {
    await Promise.race([
      watcher,
      new Promise<void>((resolve, reject) => {
        server.on('error', reject)
        signal.addEventListener('abort', () => resolve(), { once: true })
        server.listen(listenPort, '0.0.0.0')
      }),
    ])
  } finally {
    lifetime.abort()
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
      agent.destroy()
    })
    await watcher.catch(() => {})
  }
}
