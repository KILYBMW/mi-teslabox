const test = require('node:test')
const assert = require('node:assert')

const auth = require('../src/http/auth')

// minimal request/response doubles for the middleware
const request = (headers = {}, ip = '10.0.0.1', method = 'GET') => ({
  method,
  socket: { remoteAddress: ip },
  get: (name) => headers[name.toLowerCase()]
})

const response = () => {
  const res = { headers: {}, code: 200, body: null }
  res.set = (name, value) => { res.headers[name] = value; return res }
  res.status = (code) => { res.code = code; return res }
  res.type = () => res
  res.send = (body) => { res.body = body; return res }
  return res
}

const basic = (user, password) => ({ authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` })

// runs the middleware and tells if the request went through
const run = (middleware, req) => {
  const res = response()
  let passed = false
  middleware(req, res, () => { passed = true })
  return { res, passed }
}

test('the panel stays locked when there is no password', () => {
  const { res, passed } = run(auth.create({ user: 'admin' }), request(basic('admin', 'anything')))

  assert.strictEqual(passed, false)
  assert.strictEqual(res.code, 503)
})

test('the panel stays locked when the password is too short', () => {
  const { res, passed } = run(auth.create({ user: 'admin', password: 'short' }), request(basic('admin', 'short')))

  assert.strictEqual(passed, false)
  assert.strictEqual(res.code, 503)
})

test('a request without credentials gets the login box', () => {
  const { res, passed } = run(auth.create({ user: 'admin', password: 'correct horse' }), request())

  assert.strictEqual(passed, false)
  assert.strictEqual(res.code, 401)
  assert.ok(res.headers['WWW-Authenticate'].startsWith('Basic'))
})

test('the right user and password go through', () => {
  const { passed } = run(auth.create({ user: 'gonzalo', password: 'correct horse' }), request(basic('gonzalo', 'correct horse')))

  assert.strictEqual(passed, true)
})

test('a password with colons and spaces works', () => {
  const { passed } = run(auth.create({ user: 'admin', password: 'a:b c:d e' }), request(basic('admin', 'a:b c:d e')))

  assert.strictEqual(passed, true)
})

test('a wrong password or a wrong user is refused', () => {
  const middleware = auth.create({ user: 'admin', password: 'correct horse' })

  assert.strictEqual(run(middleware, request(basic('admin', 'wrong password'))).res.code, 401)
  assert.strictEqual(run(middleware, request(basic('root', 'correct horse'))).res.code, 401)
})

test('the user defaults to admin', () => {
  const { passed } = run(auth.create({ password: 'correct horse' }), request(basic('admin', 'correct horse')))

  assert.strictEqual(passed, true)
})

test('malformed Authorization headers are refused', () => {
  const middleware = auth.create({ user: 'admin', password: 'correct horse' })

  assert.strictEqual(run(middleware, request({ authorization: 'Basic' })).res.code, 401)
  assert.strictEqual(run(middleware, request({ authorization: 'Basic !!!' })).res.code, 401)
  assert.strictEqual(run(middleware, request({ authorization: 'Bearer abc' })).res.code, 401)
})

test('too many failures lock that address, even with the right password', () => {
  const middleware = auth.create({ user: 'admin', password: 'correct horse', maxFailures: 3, lockMs: 60000 })

  for (let i = 0; i < 3; i++) {
    assert.strictEqual(run(middleware, request(basic('admin', 'wrong'))).res.code, 401)
  }

  const locked = run(middleware, request(basic('admin', 'correct horse')))
  assert.strictEqual(locked.passed, false)
  assert.strictEqual(locked.res.code, 429)

  // another address is not affected
  assert.strictEqual(run(middleware, request(basic('admin', 'correct horse'), '10.0.0.2')).passed, true)
})

test('asking for the login box does not count as a failure', () => {
  const middleware = auth.create({ user: 'admin', password: 'correct horse', maxFailures: 2, lockMs: 60000 })

  for (let i = 0; i < 5; i++) {
    assert.strictEqual(run(middleware, request()).res.code, 401)
  }

  assert.strictEqual(run(middleware, request(basic('admin', 'correct horse'))).passed, true)
})

test('a forged X-Forwarded-For does not dodge the lock', () => {
  const middleware = auth.create({ user: 'admin', password: 'correct horse', maxFailures: 2, lockMs: 60000 })

  run(middleware, request({ ...basic('admin', 'wrong'), 'x-forwarded-for': '1.1.1.1' }))
  run(middleware, request({ ...basic('admin', 'wrong'), 'x-forwarded-for': '2.2.2.2' }))

  assert.strictEqual(run(middleware, request({ ...basic('admin', 'correct horse'), 'x-forwarded-for': '3.3.3.3' })).res.code, 429)
})

test('posts from another site are refused, same-origin posts go through', () => {
  const post = (headers) => run(auth.sameOrigin, request({ host: 'g21.local', ...headers }, '10.0.0.1', 'POST'))

  assert.strictEqual(post({ origin: 'http://evil.example' }).res.code, 403)
  assert.strictEqual(post({ origin: 'null' }).res.code, 403)
  assert.strictEqual(post({ referer: 'http://evil.example/page' }).res.code, 403)
  assert.strictEqual(post({ origin: 'http://g21.local' }).passed, true)
  assert.strictEqual(post({ referer: 'http://g21.local/' }).passed, true)
  assert.strictEqual(post({}).passed, true)
})

test('reads are not checked for origin', () => {
  assert.strictEqual(run(auth.sameOrigin, request({ host: 'g21.local', origin: 'http://evil.example' })).passed, true)
})
