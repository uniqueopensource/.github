#!/usr/bin/env python3
"""Keep round contributor avatars at the end of a README.

For one project (default), people come from GITHUB_REPOSITORY. With --org they
come from every public repository of that organization, each person once.

The section sits between two markers. If they are missing, it is added at the
end of the file:

    <!-- CONTRIBUTORS:START -->
    <!-- CONTRIBUTORS:END -->

GitHub strips CSS from READMEs, so each avatar is saved as a small SVG that
clips the picture to a circle, with the picture embedded.

Contributors are everyone with a commit on the default branch plus every author
of a merged pull request, so a new person shows up right after the merge, even
while the contributors API is still catching up. Bots are left out.

Usage: update.py [--readme README.md] [--assets DIR] [--org NAME] [--extra LOGIN ...] [--skip LOGIN ...]

Environment: GITHUB_REPOSITORY (owner/name), and GITHUB_TOKEN or GH_TOKEN.
"""

import argparse
import base64
import json
import os
import re
import sys
import urllib.request

START = "<!-- CONTRIBUTORS:START -->"
END = "<!-- CONTRIBUTORS:END -->"
API = os.environ.get("GITHUB_API_URL", "https://api.github.com")
SIZE = 40  # avatar size shown in the README, in pixels
EXCLUDED = {"dependabot", "github-actions", "renovate"}
LOGIN_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")


def request(url, accept="application/vnd.github+json"):
    headers = {"Accept": accept, "User-Agent": "contributors-readme-updater"}
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if token and url.startswith(API):
        headers["Authorization"] = f"Bearer {token}"
        headers["X-GitHub-Api-Version"] = "2022-11-28"
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=30)


def get_all(path):
    """Return every item of a paginated GitHub API list."""
    items, page = [], 1
    sep = "&" if "?" in path else "?"
    while True:
        with request(f"{API}/{path}{sep}per_page=100&page={page}") as resp:
            if resp.status == 204:
                return items
            batch = json.load(resp)
        items.extend(batch)
        if len(batch) < 100:
            return items
        page += 1


def is_bot(user):
    login = user.get("login", "")
    return (
        user.get("type") != "User"
        or login.endswith("[bot]")
        or login.lower() in EXCLUDED
        or not LOGIN_RE.match(login)
    )


def public_repos(org):
    """Archived projects count too. Forks do not: their history is not ours."""
    return [r["full_name"] for r in get_all(f"orgs/{org}/repos?type=public") if not r["fork"] and not r["private"]]


def collect(repos, extra, owner):
    people = {}
    for repo in repos:
        for key, found in collect_one(repo).items():
            entry = people.setdefault(key, {**found, "count": 0})
            entry["count"] += found["count"]
    if extra:
        # The short avatar address shows a blank picture for organizations.
        with request(f"{API}/users/{owner}") as resp:
            account = json.load(resp)
        for login in extra:
            if LOGIN_RE.match(login) and login.lower() not in people:
                avatar = account["avatar_url"] if login.lower() == owner.lower() else None
                people[login.lower()] = {"login": login, "avatar": avatar, "count": 1}
    return sorted(people.values(), key=lambda p: (-p["count"], p["login"].lower()))


def collect_one(repo):
    people = {}

    def add(user, count):
        if not user or is_bot(user):
            return
        key = user["login"].lower()
        entry = people.setdefault(
            key, {"login": user["login"], "avatar": user.get("avatar_url"), "count": 0}
        )
        entry["count"] = max(entry["count"], count)
        entry["avatar"] = entry["avatar"] or user.get("avatar_url")

    for user in get_all(f"repos/{repo}/contributors"):
        add(user, user.get("contributions", 0))

    merged = {}
    for pr in get_all(f"repos/{repo}/pulls?state=closed"):
        user = pr.get("user")
        if pr.get("merged_at") and user and not is_bot(user):
            merged.setdefault(user["login"].lower(), [user, 0])[1] += 1
    for user, count in merged.values():
        add(user, count)

    return people


def avatar_svg(person):
    """A round avatar with the picture embedded, like GitHub's sidebar."""
    url = person["avatar"] or f"https://avatars.githubusercontent.com/{person['login']}"
    url += ("&" if "?" in url else "?") + f"s={SIZE * 2}"
    with request(url, accept="image/*") as resp:
        kind = resp.headers.get_content_type()
        data = resp.read()
    if kind not in ("image/png", "image/jpeg", "image/gif", "image/webp"):
        kind = "image/png"
    picture = base64.b64encode(data).decode("ascii")
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" '
        'xmlns:xlink="http://www.w3.org/1999/xlink" width="80" height="80" viewBox="0 0 80 80">\n'
        '  <defs><clipPath id="c"><circle cx="40" cy="40" r="40"/></clipPath></defs>\n'
        f'  <image width="80" height="80" clip-path="url(#c)" preserveAspectRatio="xMidYMid slice" '
        f'xlink:href="data:{kind};base64,{picture}"/>\n'
        '  <circle cx="40" cy="40" r="39.5" fill="none" stroke="#1f2328" stroke-opacity="0.15"/>\n'
        "</svg>\n"
    )


def count_svg(count):
    """The grey count pill shown next to the heading, light and dark aware."""
    text = str(count)
    width = max(22, 14 + 7 * len(text))
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="20" viewBox="0 0 {width} 20">\n'
        "  <style>\n"
        "    rect { fill: #818b98; fill-opacity: 0.2; }\n"
        "    text { fill: #1f2328; font: 600 12px -apple-system, BlinkMacSystemFont, "
        "'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif; }\n"
        "    @media (prefers-color-scheme: dark) {\n"
        "      rect { fill-opacity: 0.4; }\n"
        "      text { fill: #f0f6fc; }\n"
        "    }\n"
        "  </style>\n"
        f'  <rect width="{width}" height="20" rx="10"/>\n'
        f'  <text x="{width / 2:g}" y="14" text-anchor="middle">{text}</text>\n'
        "</svg>\n"
    )


def write_if_changed(path, content):
    try:
        with open(path, encoding="utf-8") as f:
            if f.read() == content:
                return False
    except FileNotFoundError:
        pass
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(content)
    return True


def render(people, link, images, words):
    lines = [
        START,
        f'<h2>Contributors <a href="{link}"><img src="{images}/count.svg" '
        f'alt="{len(people)}" height="20" align="top"/></a></h2>',
    ]
    if words:
        lines.append(f"<p>{words}</p>")
    lines.append("<p>")
    for p in people:
        login = p["login"]
        lines.append(
            f'  <a href="https://github.com/{login}" title="{login}">'
            f'<img src="{images}/{login.lower()}.svg" width="{SIZE}" height="{SIZE}" alt="{login}"/></a>'
        )
    lines += ["</p>", END]
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--readme", default="README.md")
    parser.add_argument("--assets", default=".github/contributors", help="folder for the pictures")
    parser.add_argument("--org", help="collect from every public repository of this organization")
    parser.add_argument("--extra", nargs="*", default=[], help="logins to make sure are listed")
    parser.add_argument("--skip", nargs="*", default=[], help="logins to leave out")
    args = parser.parse_args()

    repo = os.environ.get("GITHUB_REPOSITORY")
    if not repo:
        sys.exit("GITHUB_REPOSITORY is not set")
    branch = os.environ.get("BRANCH") or "main"
    with open(args.readme, encoding="utf-8") as f:
        text = f.read()

    # Any failed request stops here, before a file is touched, so a GitHub
    # outage never removes people.
    repos = public_repos(args.org) if args.org else [repo]
    people = collect(repos, args.extra, args.org or repo.split("/")[0])
    skip = {login.lower() for login in args.skip}
    people = [p for p in people if p["login"].lower() not in skip]
    if not people:
        sys.exit("GitHub returned no contributors")
    pictures = {f"{p['login'].lower()}.svg": avatar_svg(p) for p in people}
    pictures["count.svg"] = count_svg(len(people))

    os.makedirs(args.assets, exist_ok=True)
    changed = False
    for name, picture in pictures.items():
        changed |= write_if_changed(os.path.join(args.assets, name), picture)
    for name in os.listdir(args.assets):
        if name.endswith(".svg") and name not in pictures:
            os.remove(os.path.join(args.assets, name))
            changed = True

    # Full addresses also work on npm, PyPI and the organization page.
    images = f"https://raw.githubusercontent.com/{repo}/{branch}/{args.assets}"
    link = f"https://github.com/orgs/{args.org}/repositories" if args.org else f"https://github.com/{repo}/graphs/contributors"
    words = "Thank you to everyone who has contributed to a UniqueOSS project." if args.org else ""
    section = render(people, link, images, words)
    pattern = re.compile(re.escape(START) + r".*?" + re.escape(END), re.S)
    if pattern.search(text):
        new = pattern.sub(lambda _: section, text, count=1)
    else:
        new = text.rstrip() + "\n\n" + section + "\n"
    changed |= write_if_changed(args.readme, new)
    print("changed" if changed else "unchanged")


if __name__ == "__main__":
    main()
