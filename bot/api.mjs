export function client(token, fetcher = fetch) {
  async function call(method, path, body, raw = false) {
    const res = await fetcher('https://api.github.com' + path, {
      method,
      headers: {
        accept: 'application/vnd.github+json', authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28', 'user-agent': 'uniqueoss-bot',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) throw Object.assign(new Error(`${method} ${path} returned ${res.status}`), { status: res.status })
    if (raw) return res.text()
    return res.status === 204 ? null : res.json()
  }
  async function all(path, pages = 10) {
    const out = []
    for (let page = 1; page <= pages; page++) {
      const rows = await call('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`)
      out.push(...rows)
      if (rows.length < 100) break
    }
    return out
  }
  return { call, all, get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), patch: (p, b) => call('PATCH', p, b), del: (p, b) => call('DELETE', p, b), text: (p) => call('GET', p, undefined, true) }
}
export async function orNull(promise) {
  try { return await promise } catch (e) { if (e.status === 404) return null; throw e }
}
