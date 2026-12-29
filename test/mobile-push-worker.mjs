import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
const source = readFileSync('src/frontend/public/sw.js', 'utf8')
async function deliver(item, visible = false) {
  const handlers = {},
    shown = [],
    signals = []
  const context = {
    URL,
    fetch: async () => ({ ok: true, json: async () => ({ items: item ? [item] : [] }) }),
    self: {
      location: { origin: 'https://papa.example' },
      addEventListener: (name, fn) => (handlers[name] = fn),
      registration: {
        showNotification: async (title, options) => shown.push({ title, ...options }),
      },
      clients: {
        matchAll: async () =>
          visible
            ? [{ visibilityState: 'visible', postMessage: (value) => signals.push(value) }]
            : [],
      },
    },
  }
  vm.runInNewContext(source, context)
  let pending
  handlers.push({
    data: {
      json: () => ({
        title: 'Khoản ứng',
        body: 'Old body',
        tag: 'notice',
        path: '/tai-chinh/doi-soat/a',
      }),
    },
    waitUntil: (promise) => (pending = promise),
  })
  await pending
  return { shown, signals }
}
assert.equal((await deliver({ id: 'notice', presentation: { status: 'closed' } })).shown.length, 0)
assert.equal((await deliver({ id: 'notice', presentation: { hidden: true } })).shown.length, 0)
assert.equal(
  (await deliver(null)).shown.length,
  0,
  'another session or removed notice cannot reveal old payload',
)
const background = await deliver({
  id: 'notice',
  presentation: { status: 'open', message: 'Two returns, received in full?' },
})
assert.equal(background.shown.length, 1)
assert.equal(background.shown[0].body, 'Two returns, received in full?')
assert.equal(background.shown[0].silent, false)
assert.equal(background.shown[0].icon, '/icons/app-192.png')
const foreground = await deliver({ id: 'notice' }, true)
assert.equal(foreground.shown[0].silent, true)
assert.equal(foreground.signals.length, 1)
console.log(
  'PASS actual SW handler: background system notification, correct fresh body/icon, foreground signal, obsolete/private notices suppressed',
)
