# UniqueOSS bot

One bot for all UniqueOSS projects. It runs on GitHub Actions, so there is no server. The code is here, and each project has one small file, `.github/workflows/uniqueoss-bot.yml`.

## What it does

| When | What happens |
| --- | --- |
| Someone opens their first issue or pull request | A welcome comment |
| A bug report has no version, system or steps | It asks for them and adds `needs info` |
| A new issue looks like an open one | It links the similar issues. It never closes anything |
| Someone comments `/take` | The issue is assigned to them, up to two at a time |
| Someone comments `/drop` | The issue is free again |
| A maintainer comments `/assign @name` | The issue or pull request is assigned to that person. GitHub only allows people with access, or people who have commented there |
| A maintainer comments `/unassign @name` | That person is removed from the issue or pull request |
| A pull request is opened | Labels are added from the changed files |
| Checks fail on a pull request | One comment names the failed step and tests. It is updated when the checks run again |
| Someone adds commits to an open pull request from their fork, in any public repository | A message in Discord, after the checks finish. Discord does not show these by itself |
| A contributor's pull request is merged | Thanks, and a link to a free `good first issue` |
| A contributor has waited 2 days for an answer | The `needs reply` label. It is removed after a maintainer answers |
| A project has `.github/planned-issues.json` | One issue from that list about every 6 hours, 4 a day at most, until all are posted |
| Every Monday | A summary in a private repository |

It never removes an assignee because of inactivity.

Issues and comments are handled right away. New and merged pull requests are checked once an hour, because GitHub blocks the `pull_request_target` trigger on public repositories by default. GitHub can delay scheduled runs, and it pauses them after 60 days without activity in a repository.

## Start by hand

In a project, open **Actions, UniqueOSS bot, Run workflow** and choose a task.

- `post-issues` posts one issue from the title and text you enter. Without a title it posts up to 5 from `.github/planned-issues.json`, a list of objects with `title`, `body` and `labels`. Issues that already exist are skipped. The hourly run also works through this list by itself, slowly, so that nobody gets a flood of notifications. Remove the file to stop it.
- Projects in `bot/slow-plan.json` share one timer. The workflow **Slow plan** posts one issue every few minutes given there, always in the project that waited longest, and stops at the given time. Each project gets 4 in 24 hours at most. The hourly job does not post planned issues for them.
- `post-plan` works through the list, but never posts more than 4 issues in 24 hours. `per-day` can lower that limit, not raise it. To stop it, cancel the run or remove the file.
- `release-notes` saves a draft release from the pull requests merged since the last release. Review it before you publish it.
- `check-now` runs the hourly check of pull requests and slow replies now.

## Set up once

1. [Create a GitHub App](https://github.com/organizations/uniqueopensource/settings/apps/new) for the organization. Turn off **Webhook, Active**.
2. Under repository permissions, set **Issues**, **Pull requests** and **Actions** to read and write. Actions is only used to start the two jobs in this repository after a merge or new commits.
3. Create a private key, then install the app on the projects and on this repository.
4. In the organization settings, open **Secrets and variables, Actions**. Add the variable `BOT_CLIENT_ID` and the secret `BOT_PRIVATE_KEY` with the full text of the key file. Give the projects and this repository access.
5. For the weekly summary, install the app on one private repository too, and add the variable `BOT_SUMMARY_REPO`, for example `uniqueopensource/name`.

6. For Discord messages about new commits, add the secret `DISCORD_WEBHOOK` with the address of a Discord webhook. `commits-to-discord.yml` watches every public repository, so projects need no change. To test it, run it by hand with **test** ticked.

Until step 4 is done, the bot's jobs are skipped. Release notes work without the app. Never commit the private key.

## Safety

- It never checks out or runs code from a pull request.
- Text from issues, titles and logs is treated as data.
- The bot's app token lasts one hour at most and covers issues and pull requests only. A second one can only start jobs in this repository.

## Change it

Run `node --test bot/bot.test.mjs` with Node.js 22 or newer. A change merged here applies to every project, so review it with care. To add a project, copy the workflow file into it and add the name to `bot/repos.json`.
