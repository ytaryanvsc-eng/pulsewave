# Pulsewave

Watch YouTube videos inside the app, search for anything, and save songs as **MP3** or videos as **MP4**. A rounded, liquid-glass interface for phones (frosted panels over a soft liquid background), installable as an Android app (`.apk`) or to the home screen.

**Watch**
- A home feed with categories (Music, Gaming, News, Podcasts, Sports, Comedy, Tech, Cooking, Movies) and **Show more**.
- Tap a video to watch it in the app. Use YouTube's own player: full screen, captions, speed and quality are all in it.
- Tap the arrow at the top to shrink the video into a bar above the menu. It keeps playing while you browse.
- **Up next** suggestions, with **Autoplay** to move on when a video ends.
- Search with suggestions as you type, and recent searches.
- YouTube-style cards: picture, then the channel's **logo**, the title and a download button. Tap a logo to open the channel.
- **For you**: new videos from your channels, more like what you watched lately, and popular videos as a top-up.
- **Shorts**: a full-screen tab. Swipe up for the next one, tap to pause, and download, share or subscribe from the side.
- Channel pages, **Subscribe**, and a Subscriptions tab with a row of channel logos and the newest videos from them.
- **You** tab: your profile, History, Autoplay, and a switch to turn the glass effects off.
- **Sign in with Google** (optional, see below) to bring in the channels you already follow on YouTube. Your history stays on your phone.

**Save**
- Tap the download button on any video, choose MP3 or MP4 and a quality, and watch the live progress in the Downloads tab.
- MP3: 128 / 192 / 320 kbps, with cover art and song tags.
- MP4: 360p to 1080p, in H.264 + AAC so it plays on any phone or TV.

## Sign in with your Google account

Signing in brings your YouTube subscriptions into Pulsewave: your channels, with their logos, appear in the Subscriptions tab and drive **For you**. Pulsewave reads your subscriptions and, in the Android app, can **like videos for you**, **post comments** and **upload videos** when you ask it to. It never subscribes or deletes anything for you. Subscribing to a channel inside Pulsewave is saved on your phone only. In a browser, sign-in is read-only and Likes stay on this phone.

Google doesn't let any app sign people in without the app being registered in Google Cloud, so there is a one-time setup (about 10 minutes, free). Until you do it, the **You** tab offers a profile with just your name on this phone instead.

### In the Android app (recommended)

The app signs in with Google's own account picker, the same as other apps on your phone. There is no code to copy and no secret to find.

1. Open <https://console.cloud.google.com> and create a project.
2. **APIs & Services → Library**: enable **YouTube Data API v3**.
3. **OAuth consent screen** (or **Google Auth Platform**): choose **External**, fill in the app name and your email, and add your own Google account under **Test users**. Under **Data access**, add these two scopes: `.../auth/youtube.force-ssl` (reading subscriptions, likes, comments and subscriber counts) and `.../auth/youtube.upload` (uploading videos). If you set up an earlier version, add them too; people then sign in again once so Google can ask for the new permission.
4. **Credentials → Create credentials → OAuth client ID**, application type **Android**:
   - Package name: `app.pulsewave`
   - SHA-1 certificate fingerprint: `8E:77:FF:0E:76:25:6A:55:A3:08:AA:B6:4C:FA:51:C0:38:7B:AB:1A` (the key in `android/keystore/pulsewave.jks`; if you replace that key, use its SHA-1 instead. Get it with `keytool -list -v -keystore android/keystore/pulsewave.jks -storepass pulsewave -alias pulsewave`)
5. Build and install a new APK (`bash termux/get-apk.sh`). Older APKs can't do this sign-in.
6. Open the app, then **You → Sign in with Google**. Choose your account. Google may say the app isn't verified: tap **Advanced**, then **Go to Pulsewave**, then allow access to your YouTube account.

If the sign-in fails, the app says why. "Google does not recognise this app" means the package name or SHA-1 on the Android client doesn't match this APK. "Could not finish the sign-in" usually means your account isn't listed as a test user. "Turn on YouTube Data API v3" means step 2 was skipped, or it was done in a different project than the client.

### In a browser (Chrome on the same phone, or a computer)

A browser can't use the Android client, so the server signs in with a code instead. This needs a second client, of type **TVs and Limited Input devices** (it comes with a client secret):

1. In the same project, **Credentials → Create credentials → OAuth client ID**, type **TVs and Limited Input devices**. Copy the client ID and the client secret.
2. In Termux (or the folder that holds `server.js`) create the file `.env`:
   ```bash
   echo 'GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com' > ~/pulsewave/.env
   read -rsp "Paste secret: " S; echo "GOOGLE_CLIENT_SECRET=$S" >> ~/pulsewave/.env; unset S
   ```
   Then stop the server (Ctrl+C) and start it again.
3. Open **You → Sign in with Google**. It shows a code and a button that opens `google.com/device`. Enter the code there, pick your account and allow access. Pulsewave signs in by itself a few seconds later.

Good to know:
- In the Android app, the sign-in and your channel list stay on your phone. The access token never reaches the web page or the server.
- Keep `.env` private. It is never uploaded by `get-apk.sh`, and it is left out of git and Docker builds. The browser sign-in is kept in `data/account.json` on the server (readable only by you), also left out.
- While the Google project is in **Testing** mode, Google ends the browser sign-in after 7 days, and the app may ask you to allow access again. Publish the consent screen in the Google console to avoid that.
- The browser sign-in only works on the phone or computer that runs the server. To change that on a server you trust, set `ACCOUNT_ALLOW_REMOTE=1`, and only behind HTTPS and a login.
- **Sign out** in the You tab forgets the sign-in on this phone. To also take back Pulsewave's access, remove it at <https://myaccount.google.com/permissions>.

## Friends: stories, likes and messages

Pulsewave has an Instagram-style layer for you and your friends:

- **Stories**: share a photo or a line of text. It disappears after 24 hours. People who follow you see it in the row at the top of Home, can like it, and you can see who looked and who liked.
- **Messages**: chat one to one, and send a video or Short straight from the watch screen. Tap the chat icon at the top of Home.
- **Stories** can also carry a song (found with a YouTube search, linked to the song on YouTube, not copied) or a video or Short you share from the watch screen or a Short.
- **Likes**: the Like button on videos and Shorts. In the Android app, signed in with Google, it likes the video on your real YouTube account. Without that (browser, or not signed in) it is saved on this phone only.

### Host it for your friends

Friends only connects people who use the **same Pulsewave server**. Everyone installs the APK, taps **Connect**, and enters the same server address. So one person has to run a server the others can reach (see "Put it online (HTTPS)" below). A server on your phone in Termux is only reachable by you.

- Keep `DATA_DIR` on a disk that survives restarts, or accounts and stories vanish. Many free hosts wipe their disk on every restart. The Docker image keeps it in `/data/pulsewave`.
- Set `SOCIAL_INVITE_CODE` and share it only with friends. Anyone with the address can otherwise create an account.
- Use HTTPS. Passwords and messages travel over this connection.
- Messages are **not end-to-end encrypted**: whoever runs the server can read them. There are no push notifications; the app checks for new messages while it is open.
- It is built for small groups. Moderation is limited to inviting people and blocking.
- Stories are photos and text only. Photos are resized and their location details removed.

## Create, comments and subscriber counts

- **Create** (the upload button at the top of the app): choose a video from your phone and upload it to your YouTube channel with a title, description, tags, category, who can see it and "made for kids". Uploads **start as Private**. Growth checks show what to improve before you upload, and keyword ideas come from YouTube's own search suggestions. They are advice, not a promise: nothing here can guarantee views, and buying views or fake engagement breaks YouTube's rules.
- **Comments** under a video: read the top 25 comments and post a comment as your own account (Android app, signed in with Google).
- **Subscriber counts** (You tab): see how many subscribers your channels have and how much they changed since your last check.
- **About** (You tab): what Pulsewave keeps, and what Google lets it do.

Limits to know about:

- YouTube's API has a daily quota for each Google Cloud project. The default is 10,000 units a day, and one upload uses about 1,600, so roughly six uploads a day. Comments and counts use far less.
- An upload is sent in one go. If the connection drops, start it again.
- Pulsewave can't see your analytics, so it can't tell you the best time to post.

## How it works

```
Android app / browser  ──►  Pulsewave server (Node)  ──►  yt-dlp + ffmpeg  ──►  YouTube
```

The server finds videos (search, the home feed, channels, details) and makes the MP3 and MP4 files with `yt-dlp` and `ffmpeg`. **Playback is YouTube's own embedded player**, so the video itself streams straight from YouTube to your phone, not through the server. Finished downloads are deleted from the server after 30 minutes.

**Shorts.** YouTube has no public feed of Shorts, so Pulsewave builds one from short videos (under 70 seconds) found by searching topics, mixed with what you watch and follow. It will not match YouTube's own Shorts feed exactly. Each Short plays in YouTube's player, one at a time.

**Logos.** Channel logos are read from YouTube when a channel is first seen, then remembered on your phone. If one can't be loaded, the channel shows a coloured letter instead.

Things to know about watching:
- YouTube's player may show ads, the same as on youtube.com.
- A few videos can't be played outside YouTube (the owner turned embedding off, or it is private or removed). The player then says so and offers **Open on YouTube**. You can still download most of them.
- Playback needs an internet connection even when the server runs on your phone.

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

> The Android project was written without an Android SDK to build it on, so the GitHub build is its real test. If the run fails, `get-apk.sh` prints the end of the error log. Copy it and send it over. It is usually a one-line fix.

**What needs a new APK and what doesn't.** The app screens (everything in `public/`) and the server load from your server, so changing them only needs a server restart. A new APK is only needed for changes inside `android/`, such as full-screen video support. The liquid-glass design, Shorts, logos and For you only need a server update. Signing in with Google from the app needs the new APK.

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

> **Updating?** Download the new `Pulsewave.zip`, then run the `unzip -o ...` line from step 3 again. It overwrites the old files and keeps `node_modules`. Stop the server (Ctrl+C) and start it again. To also get a new APK, run `bash termux/get-apk.sh`.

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
| `SUGGEST_URL` | Google's YouTube suggestions | Where search-as-you-type suggestions come from |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | none | Turns on **Sign in with Google** (see above) |
| `DATA_DIR` | `./data` | Where the saved Google sign-in is kept |
| `SOCIAL_INVITE_CODE` | none | If set, people need this code to create a Friends account |
| `SOCIAL_MAX_USERS` | `500` | Most Friends accounts on this server |
| `SOCIAL_STORY_TTL_MIN` | `1440` | Minutes a story stays up (24 hours) |
| `SOCIAL_DISABLED` | off | Set to `1` to turn Friends off |
| `ACCOUNT_ALLOW_REMOTE` | off | Set to `1` to allow signing in from other devices than the one running the server |

You can put these as `NAME=value` lines in a file called `.env` next to `server.js`. Real environment variables win over the file.

## Troubleshooting

- **A banner says yt-dlp or ffmpeg is missing:** install it, or set `YTDLP_PATH` / `FFMPEG_PATH`, then restart the server.
- **Search or downloads suddenly fail:** YouTube changes often. Update yt-dlp (`pip install -U yt-dlp`, or run `bash termux/setup.sh` on the phone). In Docker, rebuild the image.
- **"Sign in to confirm you're not a bot" or age-restricted videos:** export a `cookies.txt` from a browser where you're signed in to YouTube and set `YTDLP_COOKIES` to its path.
- **A video says it can't be played here:** its owner doesn't allow playing outside YouTube. Tap **Open on YouTube**, or download it instead.
- **Google sign-in fails in the Android app:** the message says why. See "In the Android app" above. Your phone also needs Google Play services.
- **The You tab says "Set up Google sign-in" in a browser:** the server has no Google keys yet. Follow "In a browser" above, then restart the server.
- **"Your Google sign-in ran out":** Google ends browser sign-ins after 7 days while the project is in Testing mode. Sign in again from the You tab.
- **Shorts or channel logos don't show:** they rely on yt-dlp. Update it (`bash termux/setup.sh`). Logos that can't load fall back to a coloured letter.
- **No frosted look, or the app feels slow:** turn off **Glass effects** in the You tab. Phones that ask for reduced transparency start with it off.
- **The video area stays black:** check your internet connection. The player loads from YouTube, not from the server.
- **The home feed is empty or an error appears:** it needs yt-dlp. See the first two points above.
- **Full screen doesn't turn the phone sideways:** build a new APK with `bash termux/get-apk.sh`. Older APKs don't have full-screen video support.
- **The app shows "Connect to your server":** the server isn't running or the address is wrong. Start it, then tap **Connect**.
- **A download in the Android app fails right away on an `http://` server:** use an `https://` address. Plain http works for a server on the same phone, but some phones restrict it for the system download manager.

## Project layout

```
server.js             API: search, home feed, video details, related, channel, channel logos, Shorts, suggestions, downloads, progress stream, file serving
social.js            Friends: accounts, stories (with music and shared videos), messages (JSON store in DATA_DIR)
studio.js            Create (upload with growth checks), subscriber counts, comments, About
account.js           Google sign-in (device flow, read-only) and the YouTube subscriptions list
public/               The web app (index.html, styles.css, app.js, service worker, Inter font)
termux/               setup.sh, start.sh (run the server on Android) and get-apk.sh (build the APK)
android/              Android app project (WebView shell, connect screen, download handling, Google sign-in)
.github/workflows/    Builds Pulsewave.apk and publishes it to Releases
Dockerfile            Server image for hosting
```

Icons are [Lucide](https://lucide.dev) (ISC licence). The font is Inter (SIL Open Font Licence).

## A note on use

Downloading from YouTube may break YouTube's Terms of Service and copyright law where you live. Only save content you own, that is under a license that allows it, or that you have permission to keep.
