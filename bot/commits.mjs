// Tells Discord when someone adds commits to an open pull request from a fork.
// Discord shows new pull requests by itself, but not later commits. This runs
// by itself, apart from the bot, and compares every open pull request in the
// organization with what it saw last time.
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { client } from './api.mjs'
import { discord } from './discord.mjs'
import { plain } from './lib.mjs'

async function openPulls(api, org) {
  const q = encodeURIComponent(`org:${org} is:pr is:open is:public`)
  const out = []
  for (let page = 1; page <= 10; page++) {
    const r = await api.get(`/search/issues?q=${q}&sort=created&order=desc&per_page=100&page=${page}`)
    // Half an answer would look like closed pull requests, so wait for a full one.
    if (r.incomplete_results) throw new Error('GitHub search was incomplete.')
    out.push(...r.items)
    if (!r.items.length || out.length >= r.total_count) break
  }
  return out
}

function message(repo, pr, added) {
  const last = added.at(-1)?.author
  const who = last?.login ?? pr.user.login
  const what = added.length ? `added ${added.length} commit${added.length === 1 ? '' : 's'}` : 'updated the commits'
  const lines = added.slice(-5).map((c) => `[\`${c.sha.slice(0, 7)}\`](https://github.com/${repo}/pull/${pr.number}/commits/${c.sha}) ${plain(c.commit.message.split('\n')[0])}`)
  if (added.length > 5) lines.unshift(`${added.length - 5} earlier, then:`)
  const icon = last?.avatar_url ?? pr.user.avatar_url
  return {
    author: { name: `${who} ${what}`, url: `https://github.com/${encodeURIComponent(who)}`, ...(icon ? { icon_url: icon } : {}) },
    title: `[${repo}] #${pr.number}: ${plain(pr.title)}`.slice(0, 250),
    url: `https://github.com/${repo}/pull/${pr.number}`,
    description: lines.join('\n').slice(0, 4000),
    color: 0x1f6feb,
  }
}

/** Returns what to remember for next time. Without an earlier state it only remembers. */
export async function watch({ api, org, state, notify, log = console.log }) {
  const known = state?.version === 1 ? state.prs : null
  const prs = {}
  for (const item of await openPulls(api, org)) {
    if (item.user?.type === 'Bot' || item.user?.login.endsWith('[bot]')) continue
    const repo = item.repository_url.split('/repos/')[1]
    const key = `${repo}#${item.number}`, old = known?.[key]
    if (old?.seen === item.updated_at) { prs[key] = old; continue }
    try {
      const pr = await api.get(`/repos/${repo}/pulls/${item.number}`)
      const from = pr.head.repo?.full_name
      const next = { sha: pr.head.sha, seen: item.updated_at }
      // A push inside one of our own repositories is already announced.
      if (known && from && from !== repo && old?.sha !== pr.head.sha) {
        const commits = await api.all(`/repos/${repo}/pulls/${item.number}/commits`, 3)
        const at = old ? commits.findIndex((c) => c.sha === old.sha) : -1
        const added = old ? (at < 0 ? [] : commits.slice(at + 1)) : commits.filter((c) => Date.parse(c.commit.committer?.date) > Date.parse(pr.created_at))
        if (old || added.length) { await notify(message(repo, pr, added)); log(`Announced ${key}`) }
      }
      prs[key] = next
    } catch (e) {
      log(`${key}: ${e.message}`)
      // Remember the old commit, so the next run tries again.
      if (old) prs[key] = { ...old, seen: null }
    }
  }
  return { version: 1, prs }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env
  try {
    const notify = discord(env.DISCORD_WEBHOOK)
    if (!notify) throw new Error('The secret DISCORD_WEBHOOK is missing.')
    if (env.TEST === 'true') await notify({ title: 'New commits will show up here', description: 'This is a test from the UniqueOSS bot. It watches every public repository.', color: 0x1f6feb })
    const state = await readFile(env.STATE, 'utf8').then(JSON.parse).catch(() => null)
    const next = await watch({ api: client(env.GITHUB_TOKEN), org: env.ORG, state, notify })
    const changed = JSON.stringify(next) !== JSON.stringify(state)
    if (changed) await writeFile(env.STATE, JSON.stringify(next))
    if (env.GITHUB_OUTPUT) await writeFile(env.GITHUB_OUTPUT, `changed=${changed}\n`, { flag: 'a' })
    console.log(`${Object.keys(next.prs).length} open pull requests${state ? '' : ', remembered for the first time'}.`)
  } catch (e) {
    console.error('commits: ' + e.message)
    process.exitCode = 1
  }
}
