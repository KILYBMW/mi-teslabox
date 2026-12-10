const crypto = require('crypto')

const settings = {
  minLength: 8,
  maxFailures: 5,
  lockMs: 5 * 60 * 1000
}

// compare through a hash so the length of the secret does not leak and the check takes the same time
const digest = (value) => crypto.createHash('sha256').update(String(value)).digest()
const same = (a, b) => crypto.timingSafeEqual(digest(a), digest(b))

const isConfigured = (password) => typeof password === 'string' && password.length >= settings.minLength

// HTTP Basic auth for the whole admin panel, locked when no valid ADMIN_PASSWORD is set
exports.create = (options) => {
  const user = options.user || 'admin'
  const password = options.password
  const maxFailures = options.maxFailures || settings.maxFailures
  const lockMs = options.lockMs || settings.lockMs
  const failures = new Map()

  return (req, res, next) => {
    res.set('Cache-Control', 'no-store')

    if (!isConfigured(password)) {
      return res.status(503).type('text/plain').send(`The admin panel is locked: set ADMIN_PASSWORD (at least ${settings.minLength} characters) in the teslabox service, then restart it.`)
    }

    // the socket address is used on purpose, X-Forwarded-For can be forged by the client
    const ip = req.socket.remoteAddress
    const now = Date.now()
    const entry = failures.get(ip)

    if (entry && entry.until > now) {
      res.set('Retry-After', Math.ceil((entry.until - now) / 1000))
      return res.status(429).type('text/plain').send('Too many failed attempts, try again later.')
    }

    const header = req.get('Authorization') || ''
    const [scheme, encoded] = header.split(' ')

    if (scheme && scheme.toLowerCase() === 'basic' && encoded) {
      const decoded = Buffer.from(encoded, 'base64').toString()
      const index = decoded.indexOf(':')

      if (index >= 0) {
        // both checks always run, so a wrong user answers as fast as a wrong password
        const okUser = same(decoded.slice(0, index), user)
        const okPassword = same(decoded.slice(index + 1), password)

        if (okUser && okPassword) {
          failures.delete(ip)
          return next()
        }
      }
    }

    // a request without credentials is only the browser asking for the login box, it is not a failed attempt
    if (header) {
      // a finished lock starts the count again
      const previous = entry && !(entry.until && entry.until <= now) ? entry.count : 0
      const count = previous + 1
      failures.set(ip, { count, until: count >= maxFailures ? now + lockMs : 0 })

      // keep the map small
      if (failures.size > 1000) {
        failures.forEach((value, key) => { if (value.until <= now) failures.delete(key) })
      }
    }

    res.set('WWW-Authenticate', 'Basic realm="TeslaBox", charset="UTF-8"')
    res.status(401).type('text/plain').send('Authentication required')
  }
}

exports.fromEnv = () => exports.create({ user: process.env.ADMIN_USER, password: process.env.ADMIN_PASSWORD })

exports.isConfigured = () => isConfigured(process.env.ADMIN_PASSWORD)

// the browser sends the saved login on its own, so a page on another site could post to the panel: only accept same-origin posts
exports.sameOrigin = (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next()
  }

  const source = req.get('Origin') || req.get('Referer')

  if (source) {
    let host = null
    try {
      host = new URL(source).host
    } catch (err) {}

    if (host !== req.get('Host')) {
      return res.status(403).type('text/plain').send('Forbidden')
    }
  }

  next()
}
