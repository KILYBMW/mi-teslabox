const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

// replace a module with a stub before notify.js loads it
const stub = (request, exports) => {
  const file = require.resolve(request)
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}

const logged = []
const calls = { animation: [], message: [] }
let animationError = null

stub('../src/config', { get: (key) => ({ carName: 'Test', emailRecipients: [], telegramRecipients: ['1'] })[key] })
stub('../src/log', { debug () {}, info () {}, warn: (m) => logged.push(m), error: (m) => logged.push(m) })
stub('../src/ping', { isAlive: () => true })
stub('../src/aws/ses', {})
stub('../src/telegram', {
  sendAnimation: (recipients, file, key, caption, cb) => { calls.animation.push(file); cb(animationError) },
  sendMessage: (recipients, text, cb) => { calls.message.push(text); cb() }
})

// the real queue retries on a timer, here the worker runs once per push
let worker
stub('better-queue', class { constructor (fn) { worker = fn } push (input) { this.input = input } cancel () {} })

const notify = require('../src/queue/notify')
notify.start()

const run = (input) => new Promise((resolve) => {
  Object.assign(input, { carName: 'Test', emailRecipients: [], telegramRecipients: ['1'], startedAt: +new Date(), step: 1, event: { type: 'sentry', angle: 'front', datetime: 'now', est_lat: 1, est_lon: 2 } })
  worker(input, (err) => resolve(err))
})

const tempGif = () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'notify-')), 'a.gif')
  fs.writeFileSync(file, 'gif')
  return file
}

test('a failed Telegram send keeps the GIF and logs the real error', async () => {
  const file = tempGif()
  animationError = new Error('ETELEGRAM: 429 Too Many Requests')
  const err = await run({ id: 'a', shortFile: file, shortKey: 'a.gif', videoUrl: 'https://x/v.mp4' })

  assert.ok(err)
  assert.ok(fs.existsSync(file))
  assert.ok(logged.some((m) => m.includes('429 Too Many Requests')))
  assert.ok(!logged.some((m) => m.includes('no connection')))
})

test('the retry sends the same GIF and removes it once sent', async () => {
  const file = tempGif()
  animationError = null
  const err = await run({ id: 'b', shortFile: file, shortKey: 'b.gif', videoUrl: 'https://x/v.mp4' })

  assert.ifError(err)
  assert.ok(calls.animation.includes(file))
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.ok(!fs.existsSync(file))
})

test('a missing GIF falls back to a text message with the video link', async () => {
  const err = await run({ id: 'c', shortFile: path.join(os.tmpdir(), 'does-not-exist.gif'), shortKey: 'c.gif', videoUrl: 'https://x/v.mp4' })

  assert.ifError(err)
  assert.ok(calls.message.some((m) => m.includes('[Video](https://x/v.mp4)')))
})

test('no connection is still reported as stalled', async () => {
  stub('../src/ping', { isAlive: () => false })
  delete require.cache[require.resolve('../src/queue/notify')]
  require('../src/queue/notify').start()

  const err = await run({ id: 'd', shortFile: tempGif(), shortKey: 'd.gif', videoUrl: 'https://x/v.mp4' })

  assert.strictEqual(err, true)
  assert.ok(logged.some((m) => m.includes('stalled: no connection')))
})
