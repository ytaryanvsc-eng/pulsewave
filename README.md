# Pulsewave

Search YouTube by song or video name and save it as **MP3** or **MP4**. A calm, light interface for phones, installable as an Android app (`.apk`) or to the home screen.

- Search by name, tap **MP3** or **MP4** on a result, or tap the result to preview it and choose a quality.
- MP3: 128 / 192 / 320 kbps, with cover art and song tags.
- MP4: 360p to 1080p, in H.264 + AAC so it plays on any phone or TV.
- Live progress, and a Downloads tab that remembers what you saved.

## How it works

```
Android app / browser  ──►  Pulsewave server (Node)  ──►  yt-dlp + ffmpeg  ──►  YouTube
```

A phone can't download from YouTube on its own, so a small server does the work: it runs `yt-dlp` and `ffmpeg`, then hands the finished file to your phone. Finished files are deleted from the server after 30 minutes.

**The APK is the app. The server still has to run somewhere.** Anyone who installs the APK needs a server address that works for them (see "Who can use your APK").

---

## 1. Get the Android app (.apk)

The `android/` folder is a complete Android project. GitHub builds it for you in the cloud, so you don't need Android Studio or a computer. You can do all of this from Termux on your phone.

### Build it with GitHub (about 10 minutes)

Make a free account at <https://github.com> first. Then, in Termux:

```bash
cd ~/pulsewave && bash termux/get-apk.sh
```

The script installs what it needs, asks for your name and email once, signs you in to GitHub, uploads the project, waits for the build, and saves `Pulsewave.apk` into your phone's Downloads folder. When it asks you to sign in, choose **GitHub.com**, **HTTPS**, **Yes**, then **Login with a web browser**. Copy the one-time code, open <https://github.com/login/device> in Chrome and enter it.

Then open the Files app, go to **Downloads**, and tap **Pulsewave.apk**. If Android blocks it, allow **Install unknown apps** for the Files app, then tap **Install**. If Play Protect warns about an unknown app, choose **Install anyway**.

<details>
<summary>The same thing by hand</summary>

```bash
pkg install -y git gh
git config --global user.name "Your Name"
git config --global user.email "you@example.com"
cd ~/pulsewave
git init -b main
git add -A
git commit -m "Pulsewave"
gh auth login -s workflow
gh repo create pulsewave --public --source=. --push
gh run watch                      # pick the "Build Android APK" run and wait for the green tick
gh release download --pattern Pulsewave.apk --dir ~/storage/downloads --clobber
```

The `-s workflow` part matters: without that permission GitHub refuses the upload of the build file. You can also download the APK from `https://github.com/YOUR-NAME/pulsewave/releases/latest` in any browser.

</details>

Every time you change something in `android/` and push, a new APK is built and published. Each build gets a higher version number, so it installs over the old one without uninstalling.

> The Android project was written without an Android SDK to build it on, so the first GitHub build is its first real test. If the run fails, open it in the Actions tab, copy the error and send it over. It is usually a one-line fix.

### Who can use your APK

The app opens a server address. Out of the box that is `http://localhost:3000`, which works when the server runs **on the same phone** (Termux, section 2).

To let other people use the APK:

1. Run the server on a machine they can reach, with HTTPS (see "Put it online" below).
2. Build the APK pointing at it:
   ```bash
   gh variable set SERVER_URL --body "https://your-server.example.com"
   gh workflow run build-apk.yml
   ```
3. Share the link `https://github.com/YOUR-NAME/pulsewave/releases/latest`. Anyone can download the APK from it while the repository is public.

Anyone can also change the address inside the app: tap **Server** at the top, or open the connect screen that appears when the server can't be reached.

Your signing key (`android/keystore/pulsewave.jks`) is stored in the repository so that updates install over each other. That is fine for personal use. Before publishing the app widely, make your own key and replace it.

---

## 2. Run the server

You need **Node 18+**, **ffmpeg** and **yt-dlp** on the machine that runs the server.

### On your Android phone (Termux)

1. Install **Termux from F-Droid** (<https://f-droid.org/packages/com.termux/>). The Play Store version is outdated.
2. Download `Pulsewave.zip` to your phone.
3. In Termux:
   ```bash
   pkg update -y && pkg install -y unzip
   termux-setup-storage          # skip if ~/storage already exists
   unzip -o ~/storage/downloads/Pulsewave.zip -d ~
   cd ~/pulsewave && bash termux/setup.sh
   ```
4. Start it: `bash termux/start.sh`
5. Open the Pulsewave app (or `http://localhost:3000` in Chrome).

Each time you want to use it, run `cd ~/pulsewave && bash termux/start.sh` first. Set Termux's battery option to **Unrestricted** so Android doesn't stop it in the background. If search or downloads stop working, run `bash termux/setup.sh` again to update yt-dlp.

### On a computer

```bash
# macOS
brew install node ffmpeg yt-dlp
# Debian / Ubuntu
sudo apt install nodejs npm ffmpeg && pip install -U yt-dlp
# Windows
winget install OpenJS.NodeJS Gyan.FFmpeg yt-dlp.yt-dlp

cd pulsewave
npm install
npm start
```

Open <http://localhost:3000>. To use it from a phone on the same Wi-Fi, open `http://YOUR-COMPUTER-IP:3000` on the phone, or enter that address in the Android app.

### Put it online (HTTPS)

```bash
docker build -t pulsewave .
docker run -d --name pulsewave -p 3000:3000 -v pulsewave-data:/data pulsewave
```

Put Caddy, nginx or Cloudflare Tunnel in front for HTTPS. Don't expose it to the open internet without a login or an allow-list, because anyone who can reach it can use your server's bandwidth.

---

## Settings (environment variables)

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Use `127.0.0.1` to keep it private to this device (Termux does this) |
| `DOWNLOAD_DIR` | `./downloads` | Where files are made before you save them |
| `FILE_TTL_MIN` | `30` | Minutes a finished file stays on the server |
| `MAX_CONCURRENT` | `2` | Downloads running at once (others wait in line) |
| `MAX_ACTIVE_PER_IP` | `4` | Active downloads allowed per device |
| `YTDLP_PATH` / `FFMPEG_PATH` | `yt-dlp` / `ffmpeg` | Use if they aren't on your `PATH` |
| `YTDLP_COOKIES` | none | Path to a `cookies.txt` for age-restricted videos or "confirm you're not a bot" errors |
| `YTDLP_EXTRA_ARGS` | none | Extra yt-dlp flags, space separated |

## Troubleshooting

- **A banner says yt-dlp or ffmpeg is missing:** install it, or set `YTDLP_PATH` / `FFMPEG_PATH`, then restart the server.
- **Search or downloads suddenly fail:** YouTube changes often. Update yt-dlp (`pip install -U yt-dlp`, or run `bash termux/setup.sh` on the phone). In Docker, rebuild the image.
- **"Sign in to confirm you're not a bot" or age-restricted videos:** export a `cookies.txt` from a browser where you're signed in to YouTube and set `YTDLP_COOKIES` to its path.
- **The app shows "Connect to your server":** the server isn't running or the address is wrong. Start it, then tap **Connect**.
- **A download in the Android app fails right away on an `http://` server:** use an `https://` address. Plain http works for a server on the same phone, but some phones restrict it for the system download manager.

## Project layout

```
server.js             API: /api/search, /api/download, progress stream, file serving
public/               The web app (index.html, styles.css, app.js, service worker, Inter font)
termux/               setup.sh, start.sh (run the server on Android) and get-apk.sh (build the APK)
android/              Android app project (WebView shell, connect screen, download handling)
.github/workflows/    Builds Pulsewave.apk and publishes it to Releases
Dockerfile            Server image for hosting
```

Icons are [Lucide](https://lucide.dev) (ISC licence). The font is Inter (SIL Open Font Licence).

## A note on use

Downloading from YouTube may break YouTube's Terms of Service and copyright law where you live. Only save content you own, that is under a license that allows it, or that you have permission to keep.
