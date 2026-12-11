#!/data/data/com.termux/files/usr/bin/bash
# Builds Pulsewave.apk on GitHub (free) and saves it to your phone's Downloads folder.
# Run from Termux:   cd ~/pulsewave && bash termux/get-apk.sh
# Safe to run again after you change something: it uploads the change and builds again.
set -e
cd "$(dirname "$0")/.."
POLL="${PW_POLL_SLEEP:-5}"   # seconds between checks (only changed by tests)

latest_run() {
  gh run list --workflow build-apk.yml --limit 1 --json databaseId -q '.[0].databaseId' 2>/dev/null || true
}

echo "==> Installing git and the GitHub CLI"
pkg install -y git gh

# git needs a name and email on every commit
if [ -z "$(git config --global user.name || true)" ]; then
  read -r -p "Your name: " NAME
  git config --global user.name "$NAME"
fi
if [ -z "$(git config --global user.email || true)" ]; then
  read -r -p "Your email: " EMAIL
  git config --global user.email "$EMAIL"
fi

# sign in to GitHub once
if ! gh auth status >/dev/null 2>&1; then
  echo
  echo "==> Sign in to GitHub"
  echo "    Choose: GitHub.com, HTTPS, Yes, then 'Login with a web browser'."
  echo "    Copy the code it shows, open https://github.com/login/device in Chrome and enter it."
  echo
  gh auth login -s workflow
fi

echo "==> Uploading the project to GitHub"
[ -d .git ] || git init -q -b main
git add -A
git commit -q -m "Pulsewave" 2>/dev/null || true

# remember the newest build so we can tell when a NEW one starts
BEFORE="$(latest_run)"
BEFORE="${BEFORE:-0}"

if git remote get-url origin >/dev/null 2>&1; then
  git push -u origin HEAD
else
  gh repo create pulsewave --public --source=. --remote=origin --push
fi
REPO_URL="$(gh repo view --json url -q .url)"

wait_for_new_run() {
  RUN=""
  for _ in $(seq 1 12); do
    RUN="$(latest_run)"
    if [ -n "$RUN" ] && [ "$RUN" != "$BEFORE" ]; then return 0; fi
    sleep "$POLL"
  done
  RUN=""
  return 1
}

echo "==> Waiting for GitHub to start the build"
if ! wait_for_new_run; then
  # nothing in android/ changed, so GitHub didn't start one by itself: start it
  echo "    Starting a build"
  gh workflow run build-apk.yml
  wait_for_new_run || true
fi
if [ -z "$RUN" ]; then
  echo "No build started. Open $REPO_URL/actions to see why, or run this script again."
  exit 1
fi

echo "==> Building the APK (5 to 10 minutes). You can leave Termux open and wait."
if ! gh run watch "$RUN" --exit-status; then
  echo
  echo "================ The build failed. The error is below. ================"
  gh run view "$RUN" --log-failed 2>/dev/null | tail -n 40 || true
  echo "======================================================================="
  echo "Send the text between the lines to Claude. Full log: $REPO_URL/actions/runs/$RUN"
  exit 1
fi

echo "==> Saving Pulsewave.apk to your Downloads folder"
mkdir -p ~/storage/downloads
gh release download --pattern Pulsewave.apk --dir ~/storage/downloads --clobber

echo
echo "Done. Open the Files app > Downloads > Pulsewave.apk and tap Install."
echo "Share link for anyone:  $REPO_URL/releases/latest"
