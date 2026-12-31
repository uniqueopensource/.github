import test from 'node:test'
import assert from 'node:assert/strict'
import { bot, weekly } from './tasks.mjs'
import * as lib from './lib.mjs'
import { discord } from './discord.mjs'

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
// Pushes to a pull request from someone's fork, as the checks start.
async function push({ runs = [], commits = ['a1', 'b2'], notify, ...o } = {}) {
  const fork = { full_name: 'ann/r', owner: { login: 'ann' } }
  const now = { id: 9, workflow_id: 8, event: 'pull_request', head_sha: 'b2', head_branch: 'fix', head_repository: fork, created_at: ago(1), actor: { login: 'ann' }, ...o }
  const sent = [], logs = []
  const h = hub({ pulls: [{ number: 5, title: 'Fix @everyone [x](y)', created_at: ago(3), user: user('ann'), head: { sha: 'b2' } }] })
  const all = h.api.all, get = h.api.get
  h.api.all = async (p) => (/\/pulls\/5\/commits/.test(p) ? commits.map((sha) => ({ sha, commit: { message: `Do ${sha} @here\n\nmore` } })) : all(p))
  h.api.get = async (p) => (/\/actions\/workflows\/8\/runs/.test(p) ? { workflow_runs: runs.map((r) => ({ head_repository: fork, ...r })) } : get(p))
  await bot({ api: h.api, repo: 'o/r', now: () => NOW, log: (t) => logs.push(t), notify: notify === undefined ? async (m) => sent.push(m) : notify })
    .handle('workflow_run', { action: 'requested', workflow_run: now })
  return { sent, logs, calls: h.calls }
}
test('commits added to an open pull request are sent to Discord once', async () => {
  const first = { id: 1, head_sha: 'a1' }
  const { sent, calls } = await push({ runs: [first, { id: 9, head_sha: 'b2' }, { id: 7, head_sha: 'zz', head_repository: { full_name: 'other/r' } }] })
  assert.equal(sent.length, 1)
  assert.equal(calls.length, 0)
  assert.equal(sent[0].author.name, 'ann added 1 commit')
  assert.equal(sent[0].url, 'https://github.com/o/r/pull/5')
  assert.match(sent[0].description, /Do b2/)
  assert.doesNotMatch(sent[0].title + sent[0].description, /@everyone|@here|more|Do a1/)
  assert.match((await push({ runs: [{ id: 1, head_sha: 'gone' }] })).sent[0].author.name, /updated the commits/)
})
test('opening, reopening and pushes inside the repository send nothing', async () => {
  assert.equal((await push({ created_at: ago(3) })).sent.length, 0)
  assert.equal((await push({ runs: [{ id: 1, head_sha: 'b2' }] })).sent.length, 0)
  assert.equal((await push({ head_repository: { full_name: 'o/r', owner: { login: 'o' } } })).sent.length, 0)
  assert.equal((await push({ event: 'push' })).sent.length, 0)
})
test('a Discord problem never stops the bot or shows the address', async () => {
  assert.deepEqual((await push({ notify: null })).logs, ['Discord is not set up.'])
  assert.match((await push({ notify: async () => { throw new Error('Discord returned 500') } })).logs[0], /not sent: Discord returned 500/)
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
  const ten = (oldest) => Array.from({ length: 10 }, (_, n) => botIssue(n ? 2 + n : oldest, { title: 'Other ' + n }))
  assert.deepEqual(await posted(ten(23)), [])
  assert.deepEqual(await posted(ten(25)), ['Plan 1'])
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
  const day = (oldest) => Array.from({ length: 30 }, (_, n) => issue(n + 1, { title: 'Old ' + n, user: user('uniqueoss[bot]', 'Bot'), created_at: ago(n ? 1 + n / 2 : oldest) }))
  const run = async (issues, perDay, plan = contents) => { const h = hub({ issues, contents: plan }); const ready = await h.bot.planReady(perDay); await h.bot.postHour(1, perDay); return [ready, h.calls.filter((c) => c[1].endsWith('/issues')).length] }
  assert.deepEqual(await run(day(23), 30), [false, 0])
  assert.deepEqual(await run(day(25), 30), [true, 1])
  assert.deepEqual(await run(day(23), 0), [true, 1])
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
