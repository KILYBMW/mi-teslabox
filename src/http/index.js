const auth = require('./auth')
const controllers = require('./controllers')
const log = require('../log')

const compression = require('compression')
const express = require('express')
const http = require('http')
const path = require('path')

const settings = {
  timeout: 60000,
  port: process.env.ADMIN_PORT ? Number(process.env.ADMIN_PORT) : 80,
  ramDir: process.env.NODE_ENV === 'production' ? '/mnt/ram' : path.join(__dirname, '../../mnt/ram')
}

let server

exports.start = (cb) => {
  cb = cb || function () {}

  const app = express()
  app.disable('x-powered-by')
  app.disable('etag')
  app.enable('case sensitive routing')
  app.enable('strict routing')
  app.set('trust proxy', 1)
  app.set('views', path.join(__dirname, './views'))
  app.set('view engine', 'hjs')
  // login and same-origin check go first, nothing is served without them
  if (!auth.isConfigured()) {
    log.warn('[http] ADMIN_PASSWORD is missing or shorter than 8 characters, the admin panel stays locked')
  }
  app.use(auth.fromEnv())
  app.use(auth.sameOrigin)
  app.use(express.urlencoded({ extended: true }))
  app.use(compression({ threshold: 100 }))

  const assetsDir = path.join(__dirname, '../assets')
  const staticParams = {
    fallthrough: true,
    lastModified: true,
    etag: false
  }

  app.use('/ram/', express.static(settings.ramDir, staticParams))
  app.get('/archive', controllers.archive)
  app.get('/log', controllers.log)
  app.get('/stream', controllers.stream)
  // upgrade runs a script as root, so it needs a POST instead of a link anyone could be tricked into opening
  app.post('/upgrade', controllers.upgrade)
  app.use('/', express.static(assetsDir, staticParams))
  app.all('/', controllers.home)
  app.use(controllers.response)
  app.use(controllers.error)

  server = http.createServer(app)
  server.timeout = settings.timeout
  server.keepAliveTimeout = settings.timeout
  server.listen(settings.port, '0.0.0.0', cb)
}

exports.end = (cb) => {
  cb = cb || function () {}

  server.close(() => cb())
}
