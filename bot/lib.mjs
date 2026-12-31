// Pure helpers. Issue, comment and log text is untrusted: it is only ever
// compared or quoted inside a code block, never executed.
export const mark = (name) => `<!-- uniqueoss-bot:${name} -->`

export function command(text) {
  const m = String(text ?? '').trim().match(/^\/(take|drop)\s*$/i)
  return m ? m[1].toLowerCase() : null
}
/** Reads `/assign @name` and `/unassign @name`. The whole comment has to be the command. */
export function assignment(text) {
  const m = String(text ?? '').trim().match(/^\/(assign|unassign)\s+@([a-z\d](?:[a-z\d-]{0,38}))$/i)
  return m ? { action: m[1].toLowerCase(), login: m[2] } : null
}

const STOP = new Set('a an and are as at be by for from in into is it its of on or not no that the this to when with add support use fix bug error issue does do can'.split(' '))
export function words(text) {
  return new Set(
    (String(text ?? '').toLowerCase().match(/[\p{L}\p{N}_.]{2,}/gu) ?? [])
      .map((w) => w.replace(/^\.+|\.+$/g, ''))
      .filter((w) => w.length > 1 && !STOP.has(w)),
  )
}
export function similarity(a, b) {
  const x = words(a), y = words(b)
  const shared = [...x].filter((w) => y.has(w)).length
  // Two shared words are the minimum, so one common name is not a match.
  return shared < 2 ? 0 : (2 * shared) / (x.size + y.size)
}
export function duplicates(issue, others) {
  return others
    .filter((o) => o.number !== issue.number && !o.pull_request)
    .map((o) => ({ number: o.number, score: similarity(issue.title, o.title) }))
    .filter((o) => o.score >= 0.5)
    .sort((a, b) => b.score - a.score || a.number - b.number)
    .slice(0, 3)
}

export function isBugReport(issue) {
  const labels = (issue.labels ?? []).map((l) => l.name ?? l)
  if (labels.includes('bug')) return true
  if (labels.includes('enhancement') || labels.includes('documentation')) return false
  return /\b(bug|crash(es|ed)?|broken|fails?|failed|error|exception|not working|doesn'?t work)\b/i.test(issue.title ?? '')
}
export function missingDetails(body) {
  const s = String(body ?? '')
  const out = []
  if (!/\bv?\d+\.\d+(\.\d+)?\b|\b[0-9a-f]{7,40}\b/i.test(s)) out.push('the version you use')
  if (!/\b(windows|macos|mac os|os x|linux|ubuntu|debian|fedora|arch|wsl|docker|alpine)\b/i.test(s)) out.push('your operating system')
  if (!/steps|reproduc|```|^\s*1[.)]\s/im.test(s)) out.push('the steps or command that show the problem')
  return out
}

export function labelsFor(files) {
  const out = new Set()
  for (const f of files) {
    if (/^\.github\/workflows\/|(^|\/)action\.ya?ml$/.test(f)) out.add('ci')
    else if (/\.(mdx?|rst)$|^docs\/|(^|\/)LICENSE[^/]*$/i.test(f)) out.add('documentation')
    if (/(^|\/)(tests?|__tests__|spec)\/|[._-]test\.[a-z]+$|(^|\/)test_[^/]+\.py$|\.spec\.[a-z]+$/i.test(f)) out.add('testing')
    if (/(^|\/)(package(-lock)?\.json|Cargo\.(toml|lock)|go\.(mod|sum)|pyproject\.toml|requirements[^/]*\.txt)$/.test(f)) out.add('dependencies')
  }
  return [...out].sort()
}

export function failedTests(log) {
  const out = new Set()
  for (const raw of String(log ?? '').split('\n')) {
    const line = raw
      .replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, '')
      .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
      .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .trim()
    if (/# (SKIP|TODO)\b/i.test(line)) continue
    if (/^(not ok \d+|--- FAIL: |FAILED \S+|FAIL:? \S+|ERROR: test|test .+ \.\.\. FAILED$|[✖✗×] )/.test(line) && !/^✖ failing tests/.test(line))
      out.add(line.replaceAll('`', "'").slice(0, 200))
    if (out.size === 10) break
  }
  return [...out]
}

export function releaseNotes(pulls, bump) {
  const groups = { 'New features': [], Fixes: [], Documentation: [], Other: [] }
  for (const p of pulls) {
    const labels = p.labels.map((l) => l.name)
    const group = labels.includes('enhancement') || /^feat/i.test(p.title) ? 'New features'
      : labels.includes('bug') || /^fix/i.test(p.title) ? 'Fixes'
        : labels.includes('documentation') || /^docs/i.test(p.title) ? 'Documentation' : 'Other'
    groups[group].push(`- ${plain(p.title)} (#${p.number})${p.user?.type === 'User' ? ` by ${p.user.login}` : ''}`)
  }
  const body = Object.entries(groups).filter(([, v]) => v.length).map(([k, v]) => `## ${k}\n\n${v.join('\n')}`).join('\n\n')
  return `${body || 'No merged pull requests since the last release.'}\n\n${bump}`.trim() + '\n'
}
/** Keep someone else's title from mentioning people or adding markup. */
export function plain(s) {
  return String(s).replace(/[\r\n]+/g, ' ').replace(/([\\`*_[\]<>|])/g, '\\$1').replace(/@/g, '@\u200b').slice(0, 200)
}
