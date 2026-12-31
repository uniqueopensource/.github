import test from 'node:test'
import assert from 'node:assert/strict'
import { bot, weekly, postSlowly } from './tasks.mjs'
import * as lib from './lib.mjs'
import { discord } from './discord.mjs'
import { watch } from './commits.mjs'

const NOW = Date.parse('2027-01-10T00:00:00Z')
const ago = (h) => new Date(NOW - h * 3600e3).toISOString()
const user = (login, type = 'User') => ({ login, type })
const issue = (number, o = {}) => ({ number, title: 'Something ' + number, body: '', state: 'open', user: user('boss'), labels: [], assignees: [], comments: 0, created_at: ago(1), ...o })

// A small in-memory GitHub, enough for the routes the bot uses.
function hub({ issues = [], comments = {}, reviews = {}, files = [], pulls = [], releases = [], events = [], jobs = [], logs = '', isPrivate = true, contents } = {}) {
  const calls = [], labels = new Set(['bug', 'help wanted'])
  const find = (n) => issues.find((i) => i.number === n)
  const none = () => { throw Object.assign(new Error('missing'), { status: 404 }) }
  async function call(method, path, body) {
    if (method !== 'GET') calls.push([method, path, body])
    const u = new URL('http://x' + path), p = decodeURIComponent(u.pathname).replace(/^\/repos\/[^/]+\/[^/]+/, '')
    const q = u.searchParams
    let m
    if (p === '') return { private: isPrivate }
    if ((m = p.match(/^\/collaborators\/(.+)\/permission$/))) return { permission: m[1] === 'boss' ? 'admin' : 'read' }
    if ((m = p.match(/^\/labels\/(.+)$/))) return labels.has(m[1]) ? {} : none()
    if (p === '/labels') return labels.add(body.name), {}
    if (p === '/issues' && method === 'GET')
      return issues.filter((i) => (q.get('state') === 'all' || i.state === 'open') && (!q.get('creator') || i.user.login === q.get('creator')) &&
        (!q.get('assignee') || i.assignees.some((a) => a.login === q.get('assignee'))) && (!q.get('labels') || i.labels.some((l) => l.name === q.get('labels'))))
    if (p === '/issues') return { number: 900 + calls.length, title: body.title }
    if ((m = p.match(/^\/issues\/(\d+)$/))) return find(+m[1])
    if ((m = p.match(/^\/issues\/(\d+)\/assignees$/))) {
      const i = find(+m[1])
      if (method === 'POST') i.assignees.push(...body.assignees.filter((l) => l !== 'stranger').map((l) => user(l)))
      else i.assignees = i.assignees.filter((a) => !body.assignees.includes(a.login))
      return i
    }
    if ((m = p.match(/^\/issues\/(\d+)\/comments$/))) return method === 'GET' ? comments[m[1]] ?? [] : {}
    if (/^\/pulls\/\d+\/files$/.test(p)) return files
    if ((m = p.match(/^\/pulls\/(\d+)\/reviews$/))) return reviews[m[1]] ?? []
    if (/^\/issues\/\d+\/events$/.test(p)) return events
    if (p === '/pulls') return pulls.filter((x) => !q.get('state') || !x.state || x.state === q.get('state'))
    if (p === '/releases') return method === 'GET' ? releases : { html_url: 'draft' }
    if (/\/jobs$/.test(p)) return { jobs }
    if (p === '/contents/.github/planned-issues.json') return contents ? { content: Buffer.from(JSON.stringify(contents)).toString('base64') } : none()
    return {}
  }
  const api = { call, all: (p) => call('GET', p), get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), patch: (p, b) => call('PATCH', p, b), del: (p, b) => call('DELETE', p, b), text: async () => logs }
  const said = () => calls.filter((c) => /\/comments(\/\d+)?$/.test(c[1])).map((c) => c[2].body)
  return { api, calls, said, bot: bot({ api, repo: 'o/r', now: () => NOW, log() {}, testCommand: 'npm test' }) }
}
const comment = (h, i, login, body) => h.bot.handle('issue_comment', { action: 'created', issue: i, comment: { user: user(login), body } })

test('a new contributor gets one comment with welcome, details and similar issues', async () => {
  const mine = issue(5, { title: 'Export crash with empty table names', user: user('new') })
  const h = hub({ issues: [mine, issue(2, { title: 'Crash when export has empty table names' }), issue(3, { title: 'Dark theme' })] })
  await h.bot.handle('issues', { action: 'opened', issue: mine })
  assert.equal(h.said().length, 1)
  assert.match(h.said()[0], /first issue/)
  assert.match(h.said()[0], /version you use/)
  assert.match(h.said()[0], /#2/)
  assert.doesNotMatch(h.said()[0], /#3/)
  assert.ok(h.calls.some((c) => c[2]?.labels?.includes('needs info')))
})
test('maintainers and complete reports are left alone', async () => {
  const boss = issue(5, { title: 'It crashes' })
  const h = hub({ issues: [boss] })
  await h.bot.handle('issues', { action: 'opened', issue: boss })
  assert.equal(h.calls.length, 0)
  assert.deepEqual(lib.missingDetails('v0.1.0 on Windows 11\n1. run it'), [])
  assert.equal(lib.isBugReport({ title: 'Support error codes', labels: [{ name: 'enhancement' }] }), false)
})
test('/take assigns, refuses a taken issue and stops at two', async () => {
  const a = issue(1), b = issue(2), c = issue(3)
  const h = hub({ issues: [a, b, c] })
  await comment(h, a, 'ann', '/take')
  assert.equal(a.assignees[0].login, 'ann')
  await comment(h, a, 'bob', '/take')
  assert.deepEqual(a.assignees.map((x) => x.login), ['ann'])
  assert.match(h.said().at(-1), /already working/)
  await comment(h, b, 'ann', ' /TAKE ')
  await comment(h, c, 'ann', '/take')
  assert.equal(c.assignees.length, 0)
  assert.match(h.said().at(-1), /already have 2/)
})
test('/drop only removes the person who asks, and text that mentions a command is ignored', async () => {
  const a = issue(1, { assignees: [user('ann')] })
  const h = hub({ issues: [a] })
  await comment(h, a, 'bob', '/drop')
  await comment(h, a, 'bob', 'I will /take this later')
  assert.equal(h.calls.length, 0)
  await comment(h, a, 'ann', '/drop')
  assert.equal(a.assignees.length, 0)
})
test('a maintainer can assign and unassign someone else', async () => {
  const a = issue(1), b = issue(2, { state: 'closed' })
  const h = hub({ issues: [a, b] })
  const who = () => a.assignees.map((x) => x.login)
  await comment(h, a, 'boss', '/assign @ann')
  assert.deepEqual(who(), ['ann'])
  assert.match(h.said().at(-1), /yours, @ann/)
  await comment(h, a, 'boss', '/assign @bob')
  assert.deepEqual(who(), ['ann'])
  assert.match(h.said().at(-1), /\/unassign @ann/)
  await comment(h, a, 'boss', '/unassign @bob')
  assert.deepEqual(who(), ['ann'])
  assert.match(h.said().at(-1), /not assigned to bob/)
  await comment(h, a, 'boss', ' /UNASSIGN @Ann ')
  assert.deepEqual(who(), [])
  await comment(h, b, 'boss', '/assign @ann')
  assert.equal(b.assignees.length, 0)
  assert.match(h.said().at(-1), /closed/)
})
test('/assign is refused for contributors and explained when GitHub refuses the person', async () => {
  const a = issue(1, { assignees: [user('ann')] }), b = issue(2)
  const h = hub({ issues: [a, b] })
  await comment(h, a, 'bob', '/unassign @ann')
  await comment(h, b, 'bob', '/assign @ann')
  assert.ok(h.said().every((s) => /only maintainers/.test(s)))
  assert.deepEqual([a.assignees.length, b.assignees.length], [1, 0])
  await comment(h, b, 'boss', '/assign @stranger')
  assert.equal(b.assignees.length, 0)
  assert.match(h.said().at(-1), /did not let me/)
  const before = h.calls.length
  for (const text of ['/assign', '/assign ann', '/assign @ann please', 'use /assign @ann', '/assign @a/b']) await comment(h, b, 'boss', text)
  assert.equal(h.calls.length, before)
})
test('/assign and /unassign work on pull requests, and /take does not', async () => {
  const pr = issue(3, { pull_request: {} })
  const h = hub({ issues: [pr] })
  await comment(h, pr, 'ann', '/take')
  assert.equal(h.calls.length, 0)
  await comment(h, pr, 'ann', '/assign @ann')
  assert.equal(pr.assignees.length, 0)
  assert.match(h.said().at(-1), /only maintainers/)
  assert.doesNotMatch(h.said().at(-1), /take/)
  await comment(h, pr, 'boss', '/assign @lw-liuwang')
  assert.deepEqual(pr.assignees.map((x) => x.login), ['lw-liuwang'])
  assert.match(h.said().at(-1), /pull request is assigned to you/)
  await comment(h, pr, 'boss', '/unassign @lw-liuwang')
  assert.equal(pr.assignees.length, 0)
  assert.match(h.said().at(-1), /to this pull request/)
})
test('the first assignee wins when two people take an issue together', async () => {
  const a = issue(1)
  const h = hub({ issues: [a] })
  const get = h.api.get
  h.api.get = async (p) => (/issues\/1$/.test(p) ? { ...a, assignees: [] } : get(p))
  a.assignees.push(user('ann'))
  await comment(h, a, 'bob', '/take')
  assert.deepEqual(a.assignees.map((x) => x.login), ['ann'])
})
test('pull requests are labelled from their files', async () => {
  assert.deepEqual(lib.labelsFor(['.github/workflows/ci.yml', 'README.md', 'test/a.test.js', 'src/a.js', 'Cargo.lock']), ['ci', 'dependencies', 'documentation', 'testing'])
  assert.deepEqual(lib.labelsFor(['src/contest.js', 'src/latest/a.js']), [])
  const pr = issue(7, { user: user('new'), pull_request: {} })
  const open = { ...pr, pull_request: undefined }
  const h = hub({ issues: [pr, issue(9, { user: user('new') })], pulls: [open], files: [{ filename: 'docs/a.md' }, { filename: 'go.mod' }], events: [{ event: 'labeled', label: { name: 'dependencies' } }] })
  await h.bot.handle('schedule', {})
  assert.equal(h.said().length, 1)
  assert.match(h.said()[0], /first pull request/)
  // dependencies was added before and then removed by a person, so it stays off.
  assert.deepEqual(h.calls.find((c) => /issues\/7\/labels$/.test(c[1]))[2].labels, ['documentation'])
})
test('the hourly check never greets or thanks twice, and leaves old pull requests alone', async () => {
  const bots = (name) => [{ user: user('uniqueoss[bot]', 'Bot'), created_at: ago(1), body: lib.mark(name) + '\nhi' }]
  const pr = issue(7, { user: user('new'), pull_request: {} })
  const done = { number: 8, state: 'closed', merged_at: ago(3), user: user('new') }
  const h = hub({ issues: [pr], pulls: [{ ...pr, pull_request: undefined }, done], comments: { 7: bots('welcome'), 8: bots('thanks') } })
  await h.bot.handle('schedule', {})
  assert.equal(h.calls.length, 0)
  const old = hub({ issues: [], pulls: [{ ...pr, created_at: ago(400) }, { ...done, merged_at: ago(400) }] })
  await old.bot.handle('schedule', {})
  assert.equal(old.calls.length, 0)
})
test('a merge brings thanks and a free issue', async () => {
  const gfi = [{ name: 'good first issue' }]
  const issues = [issue(1, { labels: gfi, assignees: [user('x')] }), issue(2, { labels: gfi })]
  const h = hub({ issues, pulls: [{ number: 9, state: 'closed', merged_at: ago(2), user: user('new') }, { number: 10, state: 'closed', merged_at: null, user: user('new') }, { number: 11, state: 'closed', merged_at: ago(2), user: user('boss') }] })
  await h.bot.handle('workflow_dispatch', { inputs: {} }, { task: 'check-now' })
  assert.equal(h.said().length, 1)
  assert.match(h.said()[0], /#2 is free/)
})
const run = { id: 4, workflow_id: 8, name: 'CI', event: 'pull_request', conclusion: 'failure', head_sha: 'abcdef1234', head_branch: 'fix', head_repository: { owner: { login: 'new' } } }
test('a failed check is explained and hostile log text stays inside the code block', async () => {
  const h = hub({ pulls: [{ number: 9, head: { sha: run.head_sha } }], jobs: [{ id: 1, name: 'test', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] }],
    logs: '2027-01-01T00:00:00.123Z \x1b[31mnot ok 3 - adds``` @everyone\x1b[0m\nok 4 - fine\n--- FAIL: TestA (0.00s)' })
  await h.bot.handle('workflow_run', { workflow_run: run })
  const s = h.said()[0]
  assert.match(s, /test, at step: Run tests/)
  assert.match(s, /--- FAIL: TestA/)
  assert.match(s, /npm test/)
  assert.equal(s.match(/```/g).length, 4)
  assert.doesNotMatch(s, /ok 4 - fine/)
})
test('a later pass updates the old comment, and stale commits are ignored', async () => {
  const old = { id: 77, user: user('uniqueoss[bot]', 'Bot'), body: lib.mark('checks-8') + '\nfailed' }
  const h = hub({ pulls: [{ number: 9, head: { sha: run.head_sha } }], comments: { 9: [{ ...old, id: 5, user: user('fake') }, old] } })
  await h.bot.handle('workflow_run', { workflow_run: { ...run, conclusion: 'success' } })
  assert.deepEqual(h.calls.map((c) => c.slice(0, 2)), [['PATCH', '/repos/o/r/issues/comments/77']])
  const other = hub({ pulls: [{ number: 9, head: { sha: 'newer' } }] })
  await other.bot.handle('workflow_run', { workflow_run: run })
  assert.equal(other.calls.length, 0)
})
// The watcher: pull requests of the whole organization, compared with last time.
function org({ prs, commits = {}, fail = false }) {
  const sent = [], logs = [], reads = []
  const api = {
    all: async (p) => commits[p.match(/pulls\/(\d+)\/commits/)[1]],
    get: async (p) => {
      reads.push(p)
      if (p.startsWith('/search/')) {
        assert.match(decodeURIComponent(p), /org:o is:pr is:open is:public/)
        return { total_count: prs.length, incomplete_results: false, items: /[?&]page=1(&|$)/.test(p) ? prs.map((x) => ({ number: x.number, updated_at: x.updated, user: x.user ?? user('ann'), repository_url: 'https://api.github.com/repos/o/r' })) : [] }
      }
      const x = prs.find((y) => p === '/repos/o/r/pulls/' + y.number)
      return { number: x.number, title: 'Fix @everyone [x](y)', state: 'open', created_at: x.created, user: user('ann'), head: { sha: x.sha, repo: x.gone ? null : { full_name: x.from ?? 'ann/r' } } }
    },
  }
  const notify = async (m) => { if (fail) throw new Error('Discord returned 500'); sent.push(m) }
  return { sent, logs, reads, run: (state) => watch({ api, org: 'o', state, notify, log: (t) => logs.push(t) }) }
}
const c = (sha, hours, message = `Do ${sha} @here\n\nmore`) => ({ sha, commit: { message, committer: { date: ago(hours) } }, author: { login: 'bob', avatar_url: 'https://a/b' } })
test('the first run only remembers, later runs announce new commits once', async () => {
  const pr = { number: 5, sha: 'a1', updated: ago(3), created: ago(9) }
  const o = org({ prs: [pr], commits: { 5: [c('a1', 10)] } })
  let state = await o.run(null)
  assert.equal(o.sent.length, 0)
  state = await o.run(state)
  assert.equal(o.reads.filter((p) => /pulls/.test(p)).length, 1) // nothing changed, so nothing was read again
  Object.assign(pr, { sha: 'b2', updated: ago(1) })
  const p = org({ prs: [pr], commits: { 5: [c('a1', 10), c('b2', 1)] } })
  state = await p.run(state)
  assert.equal(p.sent.length, 1)
  assert.equal(p.sent[0].author.name, 'bob added 1 commit')
  assert.equal(p.sent[0].url, 'https://github.com/o/r/pull/5')
  assert.match(p.sent[0].description, /Do b2/)
  assert.doesNotMatch(p.sent[0].title + p.sent[0].description, /@everyone|@here|more|Do a1/)
  await p.run(state)
  assert.equal(p.sent.length, 1)
})
test('a new pull request is silent unless commits came after it was opened', async () => {
  const state = { version: 1, prs: {} }
  const a = org({ prs: [{ number: 5, sha: 'a1', updated: ago(1), created: ago(1) }], commits: { 5: [c('a1', 2)] } })
  await a.run(state)
  assert.equal(a.sent.length, 0)
  const b = org({ prs: [{ number: 5, sha: 'b2', updated: ago(0.5), created: ago(1) }], commits: { 5: [c('a1', 2), c('b2', 0.5)] } })
  await b.run(state)
  assert.equal(b.sent[0].author.name, 'bob added 1 commit')
})
test('comments, rewritten commits, own branches and bots are handled', async () => {
  const state = { version: 1, prs: { 'o/r#5': { sha: 'a1', seen: ago(5) } } }
  const go = async (x, commits = [c('a1', 9), c('b2', 1)]) => { const o = org({ prs: [{ number: 5, sha: 'b2', updated: ago(1), created: ago(9), ...x }], commits: { 5: commits } }); await o.run(structuredClone(state)); return o.sent }
  assert.equal((await go({ sha: 'a1' })).length, 0)
  assert.equal((await go({ from: 'o/r' })).length, 0)
  assert.equal((await go({ gone: true })).length, 0)
  assert.equal((await go({ user: user('dependabot[bot]', 'Bot') })).length, 0)
  assert.match((await go({}, [c('b2', 1)]))[0].author.name, /updated the commits/)
})
test('a message that failed is tried again next time', async () => {
  const pr = { number: 5, sha: 'b2', updated: ago(1), created: ago(9) }, commits = { 5: [c('a1', 9), c('b2', 1)] }
  const bad = org({ prs: [pr], commits, fail: true })
  const state = await bad.run({ version: 1, prs: { 'o/r#5': { sha: 'a1', seen: ago(5) } } })
  assert.match(bad.logs.join(), /returned 500/)
  const good = org({ prs: [pr], commits })
  await good.run(state)
  assert.equal(good.sent.length, 1)
})
test('the Discord address is checked and never shown', async () => {
  const seen = []
  const url = 'https://discord.com/api/webhooks/123/top-secret'
  await discord(url + '/github', async (u, o) => (seen.push(u, JSON.parse(o.body)), { ok: true }))({ title: 'x' })
  assert.equal(seen[0], url)
  assert.deepEqual(seen[1].allowed_mentions, { parse: [] })
  assert.equal(discord(''), null)
  for (const bad of ['https://evil.example/api/webhooks/1/top-secret', 'http://discord.com/api/webhooks/1/top-secret'])
    assert.throws(() => discord(bad), (e) => !e.message.includes('top-secret'))
  await assert.rejects(discord(url, async () => { throw new Error('failed ' + url) })({}), (e) => !e.message.includes('top-secret'))
})
test('needs reply follows the last person who wrote', async () => {
  const mk = (n, o) => issue(n, { user: user('new'), created_at: ago(100), comments: 1, ...o })
  const h = hub({
    issues: [mk(1), mk(2), mk(3, { created_at: ago(5), comments: 0 }), mk(4, { labels: [{ name: 'needs reply' }] }), mk(5), issue(6, { created_at: ago(500) })],
    comments: { 1: [{ user: user('new'), created_at: ago(60), body: 'hello?' }], 2: [{ user: user('boss'), created_at: ago(60), body: 'hi' }],
      4: [{ user: user('boss'), created_at: ago(1), body: 'done' }], 5: [{ user: user('boss'), created_at: ago(90), body: 'yes' }, { user: user('ann'), created_at: ago(80), body: '/take' }] },
  })
  await h.bot.handle('schedule', {})
  assert.deepEqual(h.calls.filter((c) => c[0] === 'POST' && /issues/.test(c[1])).map((c) => c[1]), ['/repos/o/r/issues/1/labels'])
  assert.deepEqual(h.calls.filter((c) => c[0] === 'DELETE').map((c) => c[1]), ['/repos/o/r/issues/4/labels/needs%20reply'])
})
test('nobody is ever unassigned for being inactive', async () => {
  const h = hub({ issues: [issue(1, { assignees: [user('ann')], created_at: ago(9000) })] })
  await h.bot.handle('schedule', {})
  assert.equal(h.calls.length, 0)
})
test('posting issues is limited to five and skips titles that exist', async () => {
  const contents = Array.from({ length: 9 }, (_, i) => ({ title: 'Plan ' + i }))
  const h = hub({ issues: [issue(1, { title: 'Plan 0', state: 'closed' })], contents })
  await h.bot.handle('workflow_dispatch', { inputs: {} }, { task: 'post-issues', count: '50' })
  assert.deepEqual(h.calls.map((c) => c[2].title), ['Plan 1', 'Plan 2', 'Plan 3', 'Plan 4', 'Plan 5'])
})
test('the hourly run posts one planned issue, then waits', async () => {
  const contents = [{ title: 'Plan 1', body: 'One' }, { title: 'Plan 2', body: 'Two', labels: ['bug'] }]
  const botIssue = (hours, o) => issue(7, { user: user('uniqueoss[bot]', 'Bot'), created_at: ago(hours), ...o })
  const posted = async (issues, plan = contents) => { const h = hub({ issues, contents: plan }); await h.bot.handle('schedule', {}); return h.calls.filter((c) => c[1].endsWith('/issues')).map((c) => c[2].title) }
  assert.deepEqual(await posted([]), ['Plan 1'])
  assert.deepEqual(await posted([botIssue(1, { title: 'Plan 1' })]), [])
  assert.deepEqual(await posted([botIssue(8, { title: 'Plan 1' })]), ['Plan 2'])
  assert.deepEqual(await posted([botIssue(8, { title: 'A better title', body: 'One\r\n', state: 'closed' })]), ['Plan 2'])
  assert.deepEqual(await posted([botIssue(20, { title: 'Plan 1' }), botIssue(9, { title: 'Plan 2' })]), [])
  assert.deepEqual(await posted([botIssue(5, { title: 'Plan 1' })]), [])
  const four = (oldest) => Array.from({ length: 4 }, (_, n) => botIssue(n ? 6 * n : oldest, { title: 'Other ' + n }))
  assert.deepEqual(await posted(four(23)), [])
  assert.deepEqual(await posted(four(25)), ['Plan 1'])
  assert.deepEqual(await posted([], null), [])
  assert.deepEqual(await posted([], [{ title: '' }]), [])
})
test('post-plan spreads issues over the hour and stops at the end of the list', async () => {
  const run = async (contents, perHour) => {
    const issues = [], waits = [], h = hub({ issues, contents })
    const post = h.api.post
    h.api.post = async (p, b) => { if (p.endsWith('/issues')) issues.push(issue(issues.length + 1, { title: b.title, body: b.body })); return post(p, b) }
    await bot({ api: h.api, repo: 'o/r', now: () => NOW, log() {}, wait: async (ms) => waits.push(ms / 60e3) }).postHour(perHour)
    return [issues.map((i) => i.title), waits]
  }
  const plan = (n) => Array.from({ length: n }, (_, i) => ({ title: 'Plan ' + i, body: 'Text ' + i }))
  assert.deepEqual(await run(plan(7), 5), [['Plan 0', 'Plan 1', 'Plan 2', 'Plan 3', 'Plan 4'], [12, 12, 12, 12, 12]])
  assert.deepEqual(await run(plan(2), 5), [['Plan 0', 'Plan 1'], [12]])
  assert.deepEqual(await run(undefined, 5), [[], []])
})
test('a daily limit stops planned issues until the oldest one is a day old', async () => {
  const contents = [{ title: 'New', body: 'New text' }]
  const day = (oldest) => Array.from({ length: 4 }, (_, n) => issue(n + 1, { title: 'Old ' + n, user: user('uniqueoss[bot]', 'Bot'), created_at: ago(n || oldest) }))
  const run = async (issues, perDay, plan = contents) => { const h = hub({ issues, contents: plan }); const ready = await h.bot.planReady(perDay); await h.bot.postHour(1, perDay); return [ready, h.calls.filter((c) => c[1].endsWith('/issues')).length] }
  assert.deepEqual(await run(day(23), 4), [false, 0])
  assert.deepEqual(await run(day(25), 4), [true, 1])
  // Asking for more, or for no limit, still means four. Asking for fewer works.
  assert.deepEqual(await run(day(23), 30), [false, 0])
  assert.deepEqual(await run(day(23), 0), [false, 0])
  assert.deepEqual(await run(day(25), 3), [false, 0])
  assert.deepEqual(await run([], 30, null), [false, 0])
})
test('release notes are a draft, grouped, without mentions from titles', async () => {
  const pull = (number, title, label, merged) => ({ number, title, labels: label ? [{ name: label }] : [], merged_at: merged, user: user('ann') })
  const h = hub({ releases: [{ tag_name: 'v0.1.0', published_at: ago(100) }], pulls: [pull(1, 'Old', 'bug', ago(200)), pull(2, 'Fix @team crash', 'bug', ago(5)), pull(3, 'Rejected', '', null)] })
  await h.bot.draftRelease('v0.2.0')
  const r = h.calls[0][2]
  assert.equal(r.draft, true)
  assert.match(r.body, /## Fixes/)
  assert.doesNotMatch(r.body, /@team|Old|Rejected/)
  await assert.rejects(h.bot.draftRelease('v0.1.0'), /already exists/)
  await assert.rejects(h.bot.draftRelease('latest'), /Use a version/)
})
test('the weekly summary refuses a public repository', async () => {
  const items = [issue(1, { title: 'Help', user: user('new') })]
  const h = hub({ issues: items })
  await weekly({ api: h.api, target: 'o/private', repos: ['o/r'], now: () => NOW, log() {} })
  assert.match(h.calls[0][2].body, /Issues waiting for a reply: 1/)
  await assert.rejects(weekly({ api: hub({ isPrivate: false }).api, target: 'o/pub', repos: [], now: () => NOW }), /must be private/)
})
test('the slow plan takes turns, stops in time and ends when GitHub refuses', async () => {
  const run = async ({ until, turns = 5, refuse, broken, a = ['A1', 'A2', 'A3'] }) => {
    let time = NOW
    const posted = [], store = { 'o/a': [], 'o/b': [] }, plan = { 'o/a': a, 'o/b': ['B1'] }
    const repoOf = (p) => p.split('/').slice(2, 4).join('/')
    const api = {
      get: async (p) => { if (broken === repoOf(p)) throw new Error('down'); return { content: Buffer.from(JSON.stringify(plan[repoOf(p)].map((t) => ({ title: t, body: 'Text ' + t })))).toString('base64') } },
      all: async (p) => store[repoOf(p)],
      post: async (p, b) => { if (refuse) throw Object.assign(new Error('no'), { status: 403 }); posted.push(b.title); store[repoOf(p)].push({ title: b.title, body: b.body, user: { type: 'Bot' }, created_at: new Date(time).toISOString() }); return { number: 1 } },
    }
    const error = await postSlowly({ api, repos: ['o/a', 'o/b'], until: new Date(NOW + until * 60e3).toISOString(), minutes: 20, turns, now: () => time, wait: async (ms) => { time += ms }, log() {} }).then(() => '', (e) => e.message)
    return [posted.join(' '), error]
  }
  assert.deepEqual(await run({ until: 1000 }), ['A1 B1 A2 A3', ''])
  assert.deepEqual(await run({ until: 30 }), ['A1 B1', ''])
  assert.deepEqual(await run({ until: -1 }), ['', ''])
  assert.deepEqual(await run({ until: 1000, refuse: true }), ['', 'no'])
  assert.deepEqual(await run({ until: 1000, broken: 'o/a' }), ['B1', ''])
  // Four a day for each project: the fifth waits until the first one is a day old, and the run goes on meanwhile.
  const a = ['A1', 'A2', 'A3', 'A4', 'A5']
  assert.deepEqual(await run({ until: 1e4, turns: 72, a }), ['A1 B1 A2 A3 A4', ''])
  assert.deepEqual(await run({ until: 1e4, turns: 73, a }), ['A1 B1 A2 A3 A4 A5', ''])
})
test('the hourly run leaves projects of the slow plan alone', async () => {
  const h = hub({ issues: [], contents: [{ title: 'Plan 1', body: 'One' }] })
  await bot({ api: h.api, repo: 'o/r', now: () => NOW, log() {}, slow: true }).handle('schedule', {})
  assert.equal(h.calls.filter((c) => c[0] === 'POST' || c[1]?.endsWith?.('/issues')).length, 0)
})
