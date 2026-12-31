import { orNull } from './api.mjs'
import * as lib from './lib.mjs'

const COLORS = { ci: '1d76db', testing: '0e8a16', dependencies: '0366d6', documentation: '0075ca', 'needs reply': 'e99695', 'needs info': 'fef2c0' }
const WAIT = 48 * 3600e3
const MAX_TAKEN = 2
const RECENT = 7 * 864e5
const OPENING = 60e3 // checks that start this soon belong to opening the pull request
const PLAN_GAP = 1.75 * 3600e3 // planned issues are about two hours apart
const PLAN_DAY = 10 // and at most this many in 24 hours
const names = (item) => (item.labels ?? []).map((l) => l.name)

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

export function bot({ api, actions = api, repo, now = Date.now, wait = sleep, log = console.log, testCommand = '', notify = null }) {
  const base = `/repos/${repo}`
  const roles = new Map()
  async function maintainer(user) {
    if (!user) return false
    if (user.type === 'Bot') return true
    if (!roles.has(user.login)) {
      const r = await orNull(api.get(`${base}/collaborators/${encodeURIComponent(user.login)}/permission`))
      roles.set(user.login, ['admin', 'write'].includes(r?.permission))
    }
    return roles.get(user.login)
  }
  const say = (n, body) => api.post(`${base}/issues/${n}/comments`, { body })
  async function label(n, labels) {
    if (!labels.length) return
    for (const name of labels)
      if (!(await orNull(api.get(`${base}/labels/${encodeURIComponent(name)}`))))
        await api.post(`${base}/labels`, { name, color: COLORS[name] ?? 'ededed' })
    await api.post(`${base}/issues/${n}/labels`, { labels })
  }
  const unlabel = (n, name) => orNull(api.del(`${base}/issues/${n}/labels/${encodeURIComponent(name)}`))
  async function firstTime(user, number) {
    const [first] = await api.get(`${base}/issues?state=all&creator=${encodeURIComponent(user.login)}&sort=created&direction=asc&per_page=1`)
    return !first || first.number === number
  }

  async function issueOpened(issue) {
    if (await maintainer(issue.user)) return
    const parts = []
    if (await firstTime(issue.user, issue.number))
      parts.push(`Welcome, and thank you for opening your first issue here, @${issue.user.login}.`)
    const missing = lib.isBugReport(issue) ? lib.missingDetails(issue.body) : []
    if (missing.length) {
      parts.push(`To look into this, we also need:\n\n${missing.map((m) => '- ' + m).join('\n')}\n\nPlease remove passwords, keys and private paths before you share output.`)
      await label(issue.number, ['needs info'])
    }
    const same = lib.duplicates(issue, await api.all(`${base}/issues?state=open`))
    if (same.length)
      parts.push(`These open issues look similar: ${same.map((s) => '#' + s.number).join(', ')}. If one of them covers your problem, please add your details there. A maintainer decides whether to close this one.`)
    if (parts.length) await say(issue.number, parts.join('\n\n'))
  }

  async function take(issue, user) {
    const fresh = await api.get(`${base}/issues/${issue.number}`)
    if (fresh.state !== 'open') return say(issue.number, `@${user.login}, this issue is already closed.`)
    if (fresh.assignees.some((a) => a.login === user.login)) return say(issue.number, `@${user.login}, this issue is already yours.`)
    if (fresh.assignees.length)
      return say(issue.number, `@${user.login}, someone is already working on this one. You can pick another from the [good first issues](https://github.com/${repo}/labels/good%20first%20issue).`)
    if (!(await maintainer(user))) {
      const mine = (await api.all(`${base}/issues?state=open&assignee=${encodeURIComponent(user.login)}`)).filter((i) => !i.pull_request)
      if (mine.length >= MAX_TAKEN)
        return say(issue.number, `@${user.login}, you already have ${mine.length} open issues here (${mine.map((i) => '#' + i.number).join(', ')}). Please finish one, or comment \`/drop\` on it first.`)
    }
    const after = await api.post(`${base}/issues/${issue.number}/assignees`, { assignees: [user.login] })
    if (!after.assignees.some((a) => a.login === user.login)) {
      await label(issue.number, ['needs reply'])
      return say(issue.number, `@${user.login}, GitHub did not let me assign this to you. A maintainer will help.`)
    }
    // Two people can comment at the same moment. The first assignee keeps it.
    if (after.assignees[0].login !== user.login) {
      await api.del(`${base}/issues/${issue.number}/assignees`, { assignees: [user.login] })
      return say(issue.number, `@${user.login}, someone else took this just before you. Sorry about that.`)
    }
    return say(issue.number, `This issue is yours, @${user.login}. When you open a pull request, write \`Closes #${issue.number}\` in its description. If your plans change, comment \`/drop\`.`)
  }
  async function drop(issue, user) {
    const fresh = await api.get(`${base}/issues/${issue.number}`)
    if (!fresh.assignees.some((a) => a.login === user.login)) return
    await api.del(`${base}/issues/${issue.number}/assignees`, { assignees: [user.login] })
    return say(issue.number, `Thanks for letting us know, @${user.login}. This issue is open for anyone again.`)
  }
  // Only maintainers decide for someone else. The limit for /take does not apply.
  async function assign(issue, user, { action, login }) {
    const it = issue.pull_request ? 'this pull request' : 'this issue'
    if (!(await maintainer(user)))
      return say(issue.number, `@${user.login}, only maintainers can use \`/${action}\`.${issue.pull_request ? '' : ' To take this issue yourself, comment `/take`. To give up your own, comment `/drop`.'}`)
    const same = (a) => a.login.toLowerCase() === login.toLowerCase()
    const path = `${base}/issues/${issue.number}/assignees`
    const fresh = await api.get(`${base}/issues/${issue.number}`)
    const current = fresh.assignees.find(same)
    if (action === 'unassign') {
      if (!current) return say(issue.number, `@${user.login}, ${it} is not assigned to ${login}.`)
      await api.del(path, { assignees: [current.login] })
      return say(issue.number, `@${current.login} is no longer assigned to ${it}.`)
    }
    if (fresh.state !== 'open') return say(issue.number, `@${user.login}, ${it} is already closed.`)
    if (current) return say(issue.number, `@${user.login}, ${it} is already assigned to ${current.login}.`)
    if (fresh.assignees.length)
      return say(issue.number, `@${user.login}, ${it} is assigned to ${fresh.assignees.map((a) => a.login).join(', ')}. Comment \`/unassign @${fresh.assignees[0].login}\` first.`)
    // GitHub leaves out people it does not allow, usually without an error.
    let after = null
    try { after = await api.post(path, { assignees: [login] }) } catch (e) { if (![404, 422].includes(e.status)) throw e }
    if (!after?.assignees.some(same))
      return say(issue.number, `@${user.login}, GitHub did not let me assign this to @${login}. Check the name. Someone without access to this repository has to comment here first.`)
    if (issue.pull_request) return say(issue.number, `This pull request is assigned to you, @${login}.`)
    return say(issue.number, `This issue is yours, @${login}. When you open a pull request, write \`Closes #${issue.number}\` in its description. If your plans change, comment \`/drop\`.`)
  }
  async function commented(issue, comment) {
    if (comment.user.type === 'Bot') return
    const cmd = issue.pull_request ? null : lib.command(comment.body)
    if (cmd) return cmd === 'take' ? take(issue, comment.user) : drop(issue, comment.user)
    const other = lib.assignment(comment.body)
    if (other) return assign(issue, comment.user, other)
    if (names(issue).includes('needs info') && comment.user.login === issue.user.login) await unlabel(issue.number, 'needs info')
    if (names(issue).includes('needs reply') && (await maintainer(comment.user))) await unlabel(issue.number, 'needs reply')
  }

  // GitHub blocks pull_request_target on public repositories by default, so a
  // schedule looks for new and merged pull requests. Each step leaves a trace
  // on GitHub, which keeps a late or repeated run from doing it twice.
  const already = async (n, tag) => (await api.all(`${base}/issues/${n}/comments`)).some((c) => c.user?.type === 'Bot' && c.body.startsWith(tag))
  async function pullOpened(pr) {
    const files = await api.all(`${base}/pulls/${pr.number}/files`, 30)
    const wanted = lib.labelsFor(files.map((f) => f.filename))
    if (wanted.length) {
      // A label that was ever added is left alone, so a maintainer can remove it.
      const seen = new Set((await api.all(`${base}/issues/${pr.number}/events`)).filter((e) => e.event === 'labeled').map((e) => e.label?.name))
      await label(pr.number, wanted.filter((l) => !seen.has(l)))
    }
    const tag = lib.mark('welcome')
    if (!(await maintainer(pr.user)) && (await firstTime(pr.user, pr.number)) && !(await already(pr.number, tag)))
      await say(pr.number, `${tag}\nWelcome, and thank you for your first pull request here, @${pr.user.login}. A maintainer will review it. If it solves an issue, write \`Closes #number\` in the description.${testCommand ? `\n\nTo run the main tests on your computer:\n\n\`\`\`sh\n${testCommand}\n\`\`\`` : ''}`)
  }
  async function pullMerged(pr) {
    const tag = lib.mark('thanks')
    if ((await maintainer(pr.user)) || (await already(pr.number, tag))) return
    const open = await api.all(`${base}/issues?state=open&labels=${encodeURIComponent('good first issue')}`)
    const next = open.find((i) => !i.pull_request && !i.assignees.length)
    await say(pr.number, `${tag}\nThis is merged. Thank you for your work, @${pr.user.login}.${next ? `\n\nIf you would like another one, #${next.number} is free. Comment \`/take\` there to have it assigned to you.` : ''}`)
  }
  async function pullRequests() {
    const recent = (at) => at && now() - Date.parse(at) < RECENT
    for (const pr of await api.all(`${base}/pulls?state=open`)) if (recent(pr.created_at)) await pullOpened(pr)
    for (const pr of await api.get(`${base}/pulls?state=closed&sort=updated&direction=desc&per_page=100`)) if (recent(pr.merged_at)) await pullMerged(pr)
  }
  async function hourly() {
    await pullRequests()
    await slowReplies()
  }
  async function scheduled() {
    try { await nextPlanned() } catch (e) { log('Planned issue not posted: ' + e.message) }
    await hourly()
  }

  // Discord shows new pull requests by itself, but not commits added to one later.
  // Every push starts the checks, so the start of the checks announces it. This
  // is an extra: whatever goes wrong here is logged and nothing else is affected.
  async function commitsPushed(run) {
    if (!notify) return log('Discord is not set up.')
    try { await announce(run) } catch (e) { log('Discord message not sent: ' + e.message) }
  }
  async function announce(run) {
    const from = run.head_repository?.full_name
    // A push inside this repository is already announced by the webhook.
    if (run.event !== 'pull_request' || !from || from === repo) return
    const head = encodeURIComponent(`${run.head_repository.owner.login}:${run.head_branch}`)
    const [pr] = await api.get(`${base}/pulls?state=open&head=${head}`)
    if (!pr || pr.user.type === 'Bot') return
    const { workflow_runs: runs } = await actions.get(`${base}/actions/workflows/${run.workflow_id}/runs?event=pull_request&branch=${encodeURIComponent(run.head_branch)}&per_page=100`)
    const before = runs.filter((r) => r.id < run.id && r.head_repository?.full_name === from).sort((a, b) => b.id - a.id)
    if (before.some((r) => r.head_sha === run.head_sha)) return // reopened, nothing new
    if (Date.parse(run.created_at) - Date.parse(pr.created_at) < OPENING) return // the pull request itself
    const commits = await api.all(`${base}/pulls/${pr.number}/commits`, 3)
    const end = commits.findIndex((c) => c.sha === run.head_sha)
    const start = before.length ? commits.findIndex((c) => c.sha === before[0].head_sha) : -1
    const added = end >= 0 && start >= 0 && start < end ? commits.slice(start + 1, end + 1) : []
    const who = run.actor?.login ?? pr.user.login
    const what = added.length ? `added ${added.length} commit${added.length === 1 ? '' : 's'}` : 'updated the commits'
    const lines = added.slice(-5).map((c) => `[\`${c.sha.slice(0, 7)}\`](https://github.com/${repo}/pull/${pr.number}/commits/${c.sha}) ${lib.plain(c.commit.message.split('\n')[0])}`)
    if (added.length > 5) lines.unshift(`${added.length - 5} earlier, then:`)
    await notify({
      author: { name: `${who} ${what}`, url: `https://github.com/${encodeURIComponent(who)}`, ...(run.actor?.avatar_url ? { icon_url: run.actor.avatar_url } : {}) },
      title: `${repo.split('/')[1]} #${pr.number}: ${lib.plain(pr.title)}`.slice(0, 250),
      url: `https://github.com/${repo}/pull/${pr.number}`,
      description: lines.join('\n').slice(0, 4000),
      color: 0x1f6feb,
    })
  }

  async function checksFinished(run) {
    if (run.event !== 'pull_request' || !['failure', 'success'].includes(run.conclusion)) return
    const head = `${run.head_repository?.owner?.login}:${run.head_branch}`
    const pr = (await api.get(`${base}/pulls?state=open&head=${encodeURIComponent(head)}`)).find((p) => p.head.sha === run.head_sha)
    if (!pr) return log('No open pull request at this commit.')
    const tag = lib.mark('checks-' + run.workflow_id)
    const old = (await api.all(`${base}/issues/${pr.number}/comments`)).find((c) => c.user.type === 'Bot' && c.body.startsWith(tag))
    if (run.conclusion === 'success') {
      if (old) await api.patch(`${base}/issues/comments/${old.id}`, { body: `${tag}\n**${lib.plain(run.name)}** passes now.` })
      return
    }
    const { jobs } = await actions.get(`${base}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`)
    const lines = [], tests = new Set()
    for (const job of jobs.filter((j) => j.conclusion === 'failure').slice(0, 5)) {
      const steps = job.steps?.filter((s) => s.conclusion === 'failure').map((s) => lib.plain(s.name)) ?? []
      lines.push(`- ${lib.plain(job.name)}${steps.length ? ', at step: ' + steps.join(', ') : ''}`)
      try {
        for (const t of lib.failedTests(await actions.text(`${base}/actions/jobs/${job.id}/logs`))) tests.add(t)
      } catch (e) { log('Log not available: ' + e.message) }
    }
    const body = [tag + `\n**${lib.plain(run.name)}** failed at ${run.head_sha.slice(0, 7)}.`, lines.join('\n')]
    if (tests.size) body.push('Lines that look like failed tests:\n\n```text\n' + [...tests].slice(0, 10).join('\n') + '\n```')
    if (testCommand) body.push('To run the main tests on your computer:\n\n```sh\n' + testCommand + '\n```')
    body.push(`[Open the full log](https://github.com/${repo}/actions/runs/${run.id})`)
    const text = body.filter(Boolean).join('\n\n')
    if (old) await api.patch(`${base}/issues/comments/${old.id}`, { body: text })
    else await say(pr.number, text)
  }

  async function waitingSince(item) {
    if (item.user.type === 'Bot') return null
    let last = { user: item.user, at: item.created_at }
    const rows = item.comments ? await api.all(`${base}/issues/${item.number}/comments`) : []
    const events = rows.filter((c) => c.user?.type !== 'Bot' && !lib.command(c.body) && !lib.assignment(c.body)).map((c) => ({ user: c.user, at: c.created_at }))
    if (item.pull_request)
      for (const r of await api.all(`${base}/pulls/${item.number}/reviews`))
        if (r.submitted_at && r.user?.type !== 'Bot') events.push({ user: r.user, at: r.submitted_at })
    for (const e of events) if (Date.parse(e.at) >= Date.parse(last.at)) last = e
    return (await maintainer(last.user)) ? null : last.at
  }
  async function slowReplies() {
    for (const item of await api.all(`${base}/issues?state=open`)) {
      const since = await waitingSince(item)
      const late = since !== null && now() - Date.parse(since) >= WAIT && !item.draft && !names(item).includes('needs info')
      if (late && !names(item).includes('needs reply')) await label(item.number, ['needs reply'])
      if (!late && since === null && names(item).includes('needs reply')) await unlabel(item.number, 'needs reply')
    }
  }

  const planFile = () => orNull(actions.get(`${base}/contents/.github/planned-issues.json`))
  function readPlan(file) {
    const planned = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'))
    if (!Array.isArray(planned) || planned.some((p) => typeof p.title !== 'string' || !p.title.trim())) throw new Error('Every planned issue needs a title.')
    return planned
  }
  // A maintainer may rename an issue, so the text counts as well as the title.
  const text = (s) => String(s ?? '').replaceAll('\r\n', '\n').trim()
  const isPosted = (p, issues) => issues.some((i) => i.title === p.title.trim() || (text(p.body) && text(i.body) === text(p.body)))
  async function postOne(p) {
    const issue = await api.post(`${base}/issues`, { title: p.title.trim(), body: String(p.body ?? ''), labels: p.labels ?? ['help wanted'] })
    log(`Posted #${issue.number}`)
  }

  /** Posts one planned issue, but never two close together. */
  async function nextPlanned() {
    const file = await planFile()
    if (!file) return
    const planned = readPlan(file)
    const issues = await api.all(`${base}/issues?state=all`, 50)
    const ages = issues.filter((i) => i.user?.type === 'Bot' && !i.pull_request).map((i) => now() - Date.parse(i.created_at))
    if (ages.some((a) => a < PLAN_GAP) || ages.filter((a) => a < 864e5).length >= PLAN_DAY) return
    const next = planned.find((p) => !isPosted(p, issues))
    if (next) await postOne(next)
  }

  /** Whether the bot already opened as many issues in the last 24 hours as it may. No number means no limit. */
  const dayIsFull = (issues, perDay) => perDay > 0 && issues.filter((i) => i.user?.type === 'Bot' && !i.pull_request && now() - Date.parse(i.created_at) < 864e5).length >= perDay

  /** Whether there is a planned issue that may be posted now. */
  async function planReady(perDay = 0) {
    const file = await planFile()
    if (!file) return false
    const issues = await api.all(`${base}/issues?state=all`, 50)
    return readPlan(file).some((p) => !isPosted(p, issues)) && !dayIsFull(issues, perDay)
  }

  /** Posts planned issues evenly over one hour. The list is read again each time, so removing the file stops it. */
  async function postHour(perHour, perDay = 0) {
    for (let n = 0; n < perHour; n++) {
      const file = await planFile()
      if (!file) return log('There is no list of planned issues.')
      const planned = readPlan(file)
      const issues = await api.all(`${base}/issues?state=all`, 50)
      const [next, ...more] = planned.filter((p) => !isPosted(p, issues))
      if (!next) return log('Every planned issue is posted.')
      if (dayIsFull(issues, perDay)) return log(`${perDay} issues in 24 hours is the limit. The next run goes on.`)
      await postOne(next)
      if (more.length) await wait(3600e3 / perHour)
    }
  }

  async function postIssues({ title, body, count }) {
    let planned
    if (title?.trim()) planned = [{ title: title.trim(), body: body ?? '', labels: ['help wanted'] }]
    else {
      const file = await planFile()
      if (!file) throw new Error('Give a title, or add .github/planned-issues.json to the default branch.')
      planned = readPlan(file)
    }
    const limit = Math.min(5, Math.max(1, Number(count) || 1))
    const issues = await api.all(`${base}/issues?state=all`, 50)
    const fresh = planned.filter((p, n) => !isPosted(p, issues) && planned.findIndex((q) => q.title.trim() === p.title.trim()) === n).slice(0, limit)
    for (const p of fresh) await postOne(p)
    log(`${fresh.length} new issue(s) posted.`)
  }

  async function draftRelease(tag) {
    if (!/^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag ?? '')) throw new Error('Use a version such as v0.2.0.')
    const releases = await api.all(`${base}/releases`)
    if (releases.some((r) => r.tag_name === tag)) throw new Error(`A release or draft for ${tag} already exists.`)
    const last = releases.filter((r) => !r.draft).sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))[0]
    const since = last ? Date.parse(last.published_at) : 0
    const pulls = (await api.all(`${base}/pulls?state=closed&sort=updated&direction=desc`)).filter((p) => p.merged_at && Date.parse(p.merged_at) > since)
    const compare = last ? `[All changes since ${last.tag_name}](https://github.com/${repo}/compare/${last.tag_name}...${tag})` : ''
    const made = await api.post(`${base}/releases`, { tag_name: tag, name: tag, draft: true, prerelease: tag.includes('-'), body: lib.releaseNotes(pulls, compare) })
    log(`Draft saved: ${made.html_url}`)
  }

  async function summary() {
    const week = now() - 7 * 864e5
    const open = await api.all(`${base}/issues?state=open`)
    const fresh = open.filter((i) => !i.pull_request && Date.parse(i.created_at) >= week)
    const pulls = [], waiting = []
    for (const i of open) {
      const since = await waitingSince(i)
      const row = `- [${lib.plain(i.title)}](https://github.com/${repo}/${i.pull_request ? 'pull' : 'issues'}/${i.number})`
      if (i.pull_request && !i.draft && since) pulls.push(row)
      else if (!i.pull_request && since) waiting.push(row)
    }
    const part = (name, rows) => `**${name}: ${rows.length}**${rows.length ? '\n\n' + rows.slice(0, 20).join('\n') + (rows.length > 20 ? `\n- and ${rows.length - 20} more` : '') : ''}`
    return `## ${repo.split('/')[1]}\n\nNew issues this week: ${fresh.length}. Open in total: ${open.filter((i) => !i.pull_request).length}.\n\n${part('Pull requests waiting for you', pulls)}\n\n${part('Issues waiting for a reply', waiting)}`
  }

  async function handle(name, event, inputs = {}) {
    if (name === 'issues' && event.action === 'opened') return issueOpened(event.issue)
    if (name === 'issue_comment' && event.action === 'created') return commented(event.issue, event.comment)
    if (name === 'workflow_run') return event.action === 'requested' ? commitsPushed(event.workflow_run) : checksFinished(event.workflow_run)
    if (name === 'schedule') return scheduled()
    if (name === 'workflow_dispatch' && inputs.task === 'post-issues') return postIssues(inputs)
    if (name === 'workflow_dispatch' && inputs.task === 'check-now') return hourly()
    log('Nothing to do for this event.')
  }
  return { handle, summary, draftRelease, planReady, postHour }
}

export async function weekly({ api, target, repos, now = Date.now, log = console.log }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(target)) throw new Error('BOT_SUMMARY_REPO must look like uniqueopensource/name.')
  if (!(await api.get(`/repos/${target}`)).private) throw new Error('The summary repository must be private.')
  const parts = []
  for (const repo of repos) parts.push(await bot({ api, repo, now, log }).summary())
  const day = new Date(now()).toISOString().slice(0, 10)
  const issue = await api.post(`/repos/${target}/issues`, { title: `Weekly summary, ${day}`, body: parts.join('\n\n').slice(0, 65000) })
  log(`Summary posted as issue ${issue.number}.`)
}
