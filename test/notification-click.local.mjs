import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const script = readFileSync(new URL('../dist/frontend/sw.js', import.meta.url), 'utf8')
const origin = 'https://fixture.example'
const appointment = '/ca-nhan/cuoc-hen/2d8f0a11-4b22-4c33-9d44-112233445501'

test('the built service worker routes notification clicks to the right app tab', async () => {
  const listeners = new Map()
  const shown = []
  const windows = []
  const opened = []
  let closed = 0
  const self = {
    location: { origin },
    registration: { showNotification: async (title, options) => shown.push({ title, options }) },
    clients: { matchAll: async () => windows, openWindow: async (url) => opened.push(url) },
    addEventListener: (type, handler) => listeners.set(type, handler),
  }
  runInNewContext(script, { self, URL, Promise })

  async function dispatch(type, properties) {
    let lifetime
    listeners.get(type)({
      ...properties,
      waitUntil: (promise) => {
        lifetime = promise
      },
    })
    await lifetime
  }
  const click = (data) =>
    dispatch('notificationclick', { notification: { data, close: () => closed++ } })
  const push = (path, urgent = false) =>
    dispatch('push', { data: { json: () => ({ title: 'Lời nhắc thử', path, urgent }) } })

  await dispatch('push', {
    data: {
      json() {
        throw new SyntaxError()
      },
    },
  })
  await push('https://outside.example/')
  await push('')
  assert.equal(shown.length, 0)
  await push(appointment, true)
  const { options } = shown[0]
  const target = origin + appointment + '?trong-chat=1'
  assert.equal(options.data.url, target)
  assert.equal(options.actions[0].action, 'open-call')

  await click(undefined)
  await click({ url: 'https://outside.example/' })
  await click({ url: 'http://[' })
  assert.deepEqual(opened, [])
  await click(options.data)
  assert.deepEqual(opened, [target])
  let focused = 0
  windows.push({
    url: origin + '/',
    focus: async () => assert.fail('Unrelated tab should keep its page'),
  })
  windows.push({
    url: target,
    focus: async () => {
      focused++
      return windows.at(-1)
    },
  })
  await click(options.data)
  assert.equal(focused, 1)
  assert.deepEqual(opened, [target])
  const updates = []
  for (const window of windows) window.postMessage = (message) => updates.push({ ...message })
  await push(appointment)
  assert.deepEqual(updates, [{ type: 'papa-push' }, { type: 'papa-push' }])
  windows[1].focus = async () => {
    throw new Error('Window closed')
  }
  await click(options.data)
  assert.deepEqual(opened, [target, target])
  assert.equal(closed, 6)
})
