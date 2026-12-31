// Sends a message to a Discord channel. The address is a secret: anyone who has
// it can post, so it is never part of an error or a log.
export function discord(address, fetcher = fetch) {
  const text = String(address ?? '').trim()
  if (!text) return null
  // GitHub's own webhook uses the same address with /github at the end.
  const m = text.match(/^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/(\d+)\/([\w-]+)(?:\/github)?\/?$/)
  if (!m) throw new Error('DISCORD_WEBHOOK is not a Discord webhook address.')
  return async (embed) => {
    let status
    try {
      const res = await fetcher(`https://discord.com/api/webhooks/${m[1]}/${m[2]}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }),
        signal: AbortSignal.timeout(10e3),
      })
      if (res.ok) return
      status = `returned ${res.status}`
    } catch { status = 'could not be reached' }
    throw new Error('Discord ' + status)
  }
}
