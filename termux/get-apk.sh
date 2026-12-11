#!/data/data/com.termux/files/usr/bin/bash
# Builds Pulsewave.apk on GitHub (free) and saves it to your phone's Downloads folder.
# Run from Termux:   cd ~/pulsewave && bash termux/get-apk.sh
set -e
cd "$(dirname "$0")/.."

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
if git remote get-url origin >/dev/null 2>&1; then
  git push -u origin HEAD
else
  gh repo create pulsewave --public --source=. --remote=origin --push
fi
REPO_URL="$(gh repo view --json url -q .url)"

echo "==> Waiting for GitHub to start the build"
RUN=""
for _ in $(seq 1 18); do
  RUN="$(gh run list --workflow build-apk.yml --limit 1 --json databaseId -q '.[0].databaseId' 2>/dev/null || true)"
  [ -n "$RUN" ] && break
  sleep 5
done
if [ -z "$RUN" ]; then
  echo "No build started. Open $REPO_URL/actions to see why, or run this script again."
  exit 1
fi

echo "==> Building the APK (5 to 10 minutes). You can leave Termux open and wait."
if ! gh run watch "$RUN" --exit-status; then
  echo
  echo "The build failed. Open $REPO_URL/actions, tap the red run, and send the error message to Claude."
  exit 1
fi

echo "==> Saving Pulsewave.apk to your Downloads folder"
mkdir -p ~/storage/downloads
gh release download --pattern Pulsewave.apk --dir ~/storage/downloads --clobber

echo
echo "Done. Open the Files app > Downloads > Pulsewave.apk and tap Install."
echo "Share link for anyone:  $REPO_URL/releases/latest"
