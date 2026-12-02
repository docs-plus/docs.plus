/** @jest-environment node */

const vm = require('vm')
const path = require('path')

const rules = require(path.resolve(__dirname, './workbox-runtime-caching.js'))

const matchFirst = (urlStr, accept, destination = 'document') => {
  const url = new URL(urlStr)
  const request = {
    headers: new Headers(accept ? { accept } : {}),
    destination
  }

  for (const rule of rules) {
    const pattern = rule.urlPattern
    let hit = false
    if (pattern instanceof RegExp) {
      hit = pattern.test(url.href)
    } else if (typeof pattern === 'function') {
      // Simulate next-pwa Function.toString() serialization into sw.js.
      const compiled = vm.runInNewContext(`(${pattern.toString()})`, {
        self: { origin: 'https://docs.plus' }
      })
      hit = Boolean(compiled({ url, request }))
    }
    if (hit) {
      return { handler: rule.handler, cacheName: rule.options?.cacheName ?? null }
    }
  }

  return null
}

describe('workbox-runtime-caching markdown negotiation isolation', () => {
  it('routes Accept: text/markdown requests to NetworkOnly before others/apis caches', () => {
    expect(matchFirst('https://docs.plus/my-pad', 'text/markdown')).toEqual({
      handler: 'NetworkOnly',
      cacheName: null
    })
    expect(matchFirst('https://docs.plus/my-pad', 'text/markdown, text/html;q=0.8')).toEqual({
      handler: 'NetworkOnly',
      cacheName: null
    })
    expect(matchFirst('https://docs.plus/notes.json', 'text/markdown')).toEqual({
      handler: 'NetworkOnly',
      cacheName: null
    })
    expect(
      matchFirst('https://api.docs.plus/api/documents/my-pad/markdown', 'text/markdown')
    ).toEqual({
      handler: 'NetworkOnly',
      cacheName: null
    })
  })

  it('keeps standard HTML requests on the NetworkFirst others cache', () => {
    expect(
      matchFirst('https://docs.plus/my-pad', 'text/html,application/xhtml+xml,*/*;q=0.8')
    ).toEqual({
      handler: 'NetworkFirst',
      cacheName: 'others'
    })
    expect(matchFirst('https://docs.plus/my-pad', '*/*')).toEqual({
      handler: 'NetworkFirst',
      cacheName: 'others'
    })
  })

  it('serializes every plugin callback cleanly when workbox-build flattens newlines to spaces', async () => {
    const pluginRules = rules.filter(
      (rule) => rule.options?.cacheName === 'next-data' || rule.options?.cacheName === 'others'
    )
    expect(pluginRules).toHaveLength(2)

    for (const rule of pluginRules) {
      const plugins = rule.options?.plugins ?? []
      const stripPlugin = plugins.find((plugin) => typeof plugin.cacheKeyWillBeUsed === 'function')
      expect(stripPlugin).toBeDefined()

      // workbox-build collapses plugin function newlines to spaces in sw.js.
      const flattened = stripPlugin.cacheKeyWillBeUsed.toString().replace(/\s+/g, ' ')
      const compiled = vm.runInNewContext(`(${flattened})`, { URL })

      const withParam = { url: 'https://docs.plus/my-pad?notification_id=n-1&tab=doc' }
      expect(await compiled({ request: withParam })).toBe('https://docs.plus/my-pad?tab=doc')

      const withoutParam = { url: 'https://docs.plus/my-pad?tab=doc' }
      expect(await compiled({ request: withoutParam })).toBe(withoutParam)
    }
  })
})
