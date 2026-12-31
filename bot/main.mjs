import { appendFile, readFile } from 'node:fs/promises'
import { client } from './api.mjs'
import { bot, weekly } from './tasks.mjs'
import { discord } from './discord.mjs'

const env = process.env
const api = client(env.BOT_TOKEN)
const mode = process.argv[2]
let notify = null
try { notify = discord(env.DISCORD_WEBHOOK) } catch (e) { console.log(e.message) }
try {
  if (mode === 'weekly') {
    const repos = JSON.parse(await readFile(new URL('./repos.json', import.meta.url), 'utf8'))
    await weekly({ api, target: env.SUMMARY_REPO, repos })
  } else {
    const b = bot({ api, actions: client(env.ACTIONS_TOKEN || env.BOT_TOKEN), repo: env.GITHUB_REPOSITORY, testCommand: env.TEST_COMMAND ?? '', notify })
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
