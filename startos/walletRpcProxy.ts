import { createHash, timingSafeEqual } from 'node:crypto'
import * as http from 'node:http'
import { T } from '@start9labs/start-sdk'
import { storeJson } from './fileModels/store.json'

const MAX_BODY_BYTES = 32 * 1024 * 1024
const UPSTREAM_TIMEOUT_MS = 60_000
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
  if (res.headersSent || res.writableEnded) return
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json',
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
  abort,
}: {
  effects: T.Effects
  listenPort: number
  upstreamPort: number
  abort: AbortSignal
}): Promise<void> {
  const initialToken = await storeJson.read((s) => s.walletRpcToken).once()
  let expectedDigest: Buffer | null =
    initialToken && initialToken.length > 0 ? tokenDigest(initialToken) : null

  const watcher = (async () => {
    try {
      for await (const next of storeJson
        .read((s) => s.walletRpcToken)
        .watch(effects, abort)) {
        if (abort.aborted) break
        expectedDigest = next && next.length > 0 ? tokenDigest(next) : null
      }
    } catch {
      // Aborted when the daemon stops.
    }
  })()

  const agent = new http.Agent({
    keepAlive: true,
    maxSockets: 64,
  })

  const server = http.createServer((req, res) => {
    if (!isAuthorizedPath(req.url, expectedDigest)) {
      req.resume()
      sendJson(res, 401, { error: 'Unauthorized' })
      return
    }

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
      })
      res.end()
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
        upstreamRes.pipe(res)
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

  server.headersTimeout = 15_000
  server.requestTimeout = UPSTREAM_TIMEOUT_MS + 5_000

  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        cleanup()
        reject(err)
      }
      const onAbort = () => {
        cleanup()
        server.closeAllConnections()
        server.close(() => resolve())
      }
      const cleanup = () => {
        server.off('error', onError)
        abort.removeEventListener('abort', onAbort)
      }

      if (abort.aborted) {
        resolve()
        return
      }
      server.on('error', onError)
      abort.addEventListener('abort', onAbort, { once: true })
      server.listen(listenPort, '0.0.0.0')
    })
  } finally {
    agent.destroy()
    await watcher
  }
}
