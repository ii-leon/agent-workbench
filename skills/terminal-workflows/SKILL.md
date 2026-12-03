---
name: terminal-workflows
description: A safe command cookbook for inspecting, building, testing, debugging and verifying work in the workspace.
---
# Terminal workflows

Use `run_command` freely for real work. The shell runs with cwd set to the workspace root. Chain commands when it is efficient, but keep each command understandable.

## Inspect
- `pwd && ls -la`
- `find . -maxdepth 2 -type f -not -path '*/node_modules/*' | sort`
- `du -sh ./* 2>/dev/null | sort -h`
- `node --version && npm --version`
- `git status --short` / `git log --oneline -5`

## Find and replace
- `rg "TODO|FIXME" -n .` (fallback: `grep -RIn "TODO" --exclude-dir=node_modules .`)
- `rg -l "old-name" --glob '*.ts' .`
- Prefer `edit_file` for source changes; use the shell only for bulk mechanical rewrites.

## Files and archives
- `mkdir -p src/components && cp template.html src/components/Card.html`
- `unzip -l archive.zip` then `unzip archive.zip -d extracted/`
- `tar -tzf archive.tgz` then `tar -xzf archive.tgz -C target/`

## Downloading real assets
Use this pattern instead of curl. It fails loudly instead of saving HTML error pages as images.

```
python3 - <<'PY'
import os, urllib.request
items = [("hero.jpg", "https://example.com/real.jpg"), ("menu.jpg", "https://example.com/menu.jpg")]
os.makedirs("assets", exist_ok=True)
for name, url in items:
    try:
        request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(request, timeout=20) as response:
            content_type = response.headers.get("Content-Type", "")
            data = response.read()
        if response.status != 200 or not content_type.startswith("image/") or len(data) < 2048:
            print(f"SKIP {name}: status={response.status} type={content_type} bytes={len(data)}")
            continue
        with open(os.path.join("assets", name), "wb") as out:
            out.write(data)
        print(f"OK {name}: {content_type} {len(data)} bytes")
    except Exception as error:
        print(f"FAIL {name}: {error}")
PY
```

After downloading, verify with `file assets/*.jpg` and check every referenced local path with a browser audit. Try at most three candidate URLs per asset, then search for a new source. Never copy one image to another filename and claim it is a different asset.

## Node and web
- `npm install` / `npm ci` when a lockfile exists
- `npm run build` / `npm test` / `npm run typecheck`
- `npx vite --host 127.0.0.1 --port <devPort>` where `<devPort>` comes from `project_server action=info`
- `node --check script.js` for a quick syntax check
- `python3 -c "import urllib.request; r=urllib.request.urlopen('http://127.0.0.1:<devPort>'); print(r.status); print(r.read(500).decode('utf-8','replace'))"` to verify a server and inspect HTML
- curl is not available in this environment; do not retry it. Use python3 urllib.request or node fetch.

## Python and data
- `python3 -m http.server <devPort> --bind 127.0.0.1`
- `python3 -m json.tool data.json > /dev/null` to validate JSON
- `python3 -c "import csv; print(list(csv.DictReader(open('data.csv')))[:3])"`

## Processes and ports
- `ss -tlnp` to see what is listening
- `lsof -i :<devPort>` when available
- `ps -p <pid> -o pid,cmd`
- Call `project_server action=info` once. It returns `gatewayPort` (public preview) and `devPort` (this project's dev server only). These are fixed and exclusive; never scan, invent, borrow or register another port.
- Start long-lived servers with `run_command` using `background=true` and `readyUrl=http://127.0.0.1:<devPort>/`; capture the returned PID and log path. Do not hand-write nohup chains unless background mode is unavailable.
- If `devPort` is busy, stop only the PID you started for this project, or fix that exact process. Never choose a new port, never touch port 3001, and never kill a process you did not start.
- For a local web app, bind it to `devPort`, then call `project_server action=register` with no port (or exactly `devPort`) and share only the gateway URL returned by `project_server action=info`. That URL already uses the configured public origin (currently `https://systembot.cyou/__gateway/<gatewayPort>/`); do not replace it with `localhost` or guess a different IP.
- Use `http://localhost:<gatewayPort>` only for your own headless-browser verification; give the user the public gateway URL.
- The gateway requires the app sign-in cookie for that exact host. Tell the user to sign in at the same public host first (for example `http://PUBLIC_HOST:3001`) before opening the gateway port.
- If the public gateway URL times out, check the host firewall first: the gateway range `42000-42999/tcp` must be allowed in addition to the main app port. Dev ports `43000-43999/tcp` are local only and must not be exposed.

## Verification
- `npm run build && npm run typecheck`
- `node -e "JSON.parse(require('fs').readFileSync('data.json','utf8'))"`
- Re-open a file you wrote and confirm its final content.

## Safety
- Never run destructive commands against paths outside the workspace.
- Do not use `rm -rf /`, `mkfs`, `shutdown`, `reboot` or fork bombs.
- Prefer explicit paths over wildcards. If a command is risky, explain it in `reason` so the approval card is clear.
- If a command fails, read the error and any `[run-command diagnosis]` block, adjust, and try a different approach instead of repeating it blindly.
- Stop after three failed attempts on the same goal; state the blocker and change strategy rather than burning tokens on identical retries.
