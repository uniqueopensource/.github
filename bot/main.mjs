import { appendFile, readFile } from 'node:fs/promises'
import { client } from './api.mjs'
import { bot, postSlowly, weekly } from './tasks.mjs'

const env = process.env
const api = client(env.BOT_TOKEN)
const mode = process.argv[2]
try {
  const read = async (name) => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'))
  const plan = await read('./slow-plan.json')
  if (mode === 'weekly') await weekly({ api, target: env.SUMMARY_REPO, repos: await read('./repos.json') })
  else if (mode === 'slow') await postSlowly({ api, actions: client(env.ACTIONS_TOKEN), ...plan, turns: Math.max(1, Math.floor(55 / plan.minutes) + 1) })
  else {
    const slow = plan.repos.some((r) => r.toLowerCase() === env.GITHUB_REPOSITORY?.toLowerCase())
    const b = bot({ api, actions: client(env.ACTIONS_TOKEN || env.BOT_TOKEN), repo: env.GITHUB_REPOSITORY, testCommand: env.TEST_COMMAND ?? '', slow })
    if (mode === 'release') await b.draftRelease(env.INPUT_VERSION)
    else if (mode === 'plan') await b.postHour(Math.min(10, Math.max(1, Number(env.PER_HOUR) || 5)), Number(env.PER_DAY) || 0)
    else if (mode === 'plan-ready') await appendFile(env.GITHUB_OUTPUT, `ready=${await b.planReady(Number(env.PER_DAY) || 0)}\n`)
    else {
      const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'))
      await b.handle(env.GITHUB_EVENT_NAME, event, event.inputs ?? {})
    }
  }
} catch (e) {
  console.error('uniqueoss bot: ' + e.message)
  process.exitCode = 1
}
