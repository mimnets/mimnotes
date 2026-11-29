# Run it at home with no domain (Kiri)

[← Back to README](../README.md)

No domain, no server rental, no router setup: run mimnotes on a **home server, a Raspberry Pi or your own PC**, and use it from **anywhere, on any device**, as an installed app.

[Kiri](https://runkiri.com/) runs the Docker container, and its **Share** feature gives it a public HTTPS address like `https://mimnotes-abc123.runkiri.cloud`. Kiri opens one encrypted connection *out* from your computer to Kiri Cloud, and visitors reach your app through it. Nothing on your network is opened to the internet.

```
 phone / laptop, anywhere ──HTTPS──▶ Kiri Cloud ◀── encrypted tunnel ── your PC / Pi at home ── mimnotes :3000
```

**Good to know first**

- Kiri is free and **in beta**. Sharing needs a free Kiri Cloud account, made by signing in with **GitHub**.
- The link is **public**: anyone with it reaches the mimnotes sign-in page. Your password, and your Secrets passphrase for Secrets, protect your notes.
- The first visit in a browser shows a short **Kiri Cloud notice page** (step 6).
- Kiri's plans set a speed limit and a monthly transfer allowance. The numbers are not published; Kiri shows yours in the app.
- The computer must be **on**, and Kiri **running**, for the link to work. Your devices keep working offline in the meantime and sync when it is back.

## 1. Install Kiri

| System | How |
| --- | --- |
| **Windows** 10/11 (x64 or ARM) | Download the `.msi` from [runkiri.com/download](https://runkiri.com/download/) and run it. No admin rights needed. Windows warns that it is not signed: choose *More info → Run anyway*. On first start Kiri sets up WSL2 by itself. |
| **Mac** (macOS 14+) | `brew install --cask libracoder/kiri/kiri`, or the `.dmg` from the download page, or the script below |
| **Linux** (x86-64 or ARM64, with systemd) | `curl -fsSL https://runkiri.com/install.sh \| bash` |
| **Raspberry Pi** | Use the **64-bit** Raspberry Pi OS and the Linux line above. Kiri's docs list 64-bit ARM Linux, but don't name the Pi; a 32-bit OS will not work. |

On Linux, finish the setup once with `sudo kiri host-access $USER` (or *Allow access* in the Kiri window). Kiri then starts by itself at boot; check it with `systemctl status kiri`.

More: [Kiri install docs](https://docs.runkiri.com/install/).

## 2. Start mimnotes in Kiri

Kiri works with the usual `docker` commands (on Linux the `kiri` package includes them), so the normal steps work. Use Kiri's own terminal (the **Terminal** button at the bottom of the window), or any terminal:

```bash
git clone <this repo> mimnotes && cd mimnotes
cp .env.example .env && nano .env      # set TZ, e.g. Asia/Dhaka
docker compose up -d --build
```

On Windows, see [Commands on each system](setup.md#commands-on-each-system). Keep `COOKIE_SECURE=true` (the default): the Kiri link is HTTPS.

mimnotes shows up under **Compose**, running, with port `3000→3000`:

![mimnotes running in Kiri, with the Share button](images/kiri/01-app-running.png)

## 3. Share it

Click **Share** on the mimnotes row. The first time, Kiri asks you to sign in:

![Sign in to share mimnotes: Continue with GitHub](images/kiri/02-sign-in-prompt.png)

Click **Continue with GitHub**. Kiri shows a code, and GitHub opens in your browser:

![Kiri shows a one-time code and waits for GitHub](images/kiri/05-device-code.png)

## 4. Approve it on GitHub

1. Pick your GitHub account and click **Continue**.

   ![GitHub Device Activation](images/kiri/03-github-account.png)

2. Type (or paste) the code from Kiri, then **Continue**.

   ![Authorize your device: enter the code](images/kiri/04-github-code-page.png)
   ![The code entered](images/kiri/06-code-entered.png)

3. Click **Authorize runkiri**. Kiri only asks to read your email address.

   ![Authorize Kiri Share](images/kiri/07-authorize-kiri.png)

4. Done.

   ![Your device is now connected](images/kiri/08-connected.png)

## 5. Your link

Back in Kiri, the Share column says **Live**:

![mimnotes is Live](images/kiri/09-share-live.png)

Click it to see the link, with **Copy** and **Open**:

![You're sharing mimnotes: the runkiri.cloud link](images/kiri/10-share-link.png)

**Keep the same link.** Devices install the app for one address, so a link that changes means installing again. Reserve a name once, from Kiri's terminal:

```bash
kiri share login                        # only if you did not sign in through the window
kiri share reserve mimnotes-yourname    # keeps https://mimnotes-yourname.runkiri.cloud for you
kiri share 3000 --name mimnotes-yourname
```

`kiri share names` lists your names. A share started in a terminal runs until you press Ctrl+C. Kiri's docs don't say whether a share comes back by itself after a restart, so after rebooting, check that it shows **Live** and press **Share** again if not. More: [Kiri Share docs](https://docs.runkiri.com/share/).

## 6. Open it on your devices

Open the link on any phone, tablet or computer. The first time, Kiri Cloud shows its notice page: click **Continue to site**.

![Kiri Cloud notice page: Continue to site](images/kiri/11-kiri-notice-page.png)

Then mimnotes opens, on the computer and on the phone alike:

![mimnotes sign-in on a computer, through the runkiri.cloud link](images/kiri/12-mimnotes-on-pc.png)

<img src="images/kiri/13-mimnotes-on-phone.png" alt="mimnotes sign-in on a phone, through the runkiri.cloud link" width="300">

The very first time, it shows the welcome screen that makes your password and Secrets passphrase ([Setup → First start](setup.md#3-first-start)).

**Install it as an app** on each device: Chrome on Android, *Install app*; on iPhone, Safari, Share, *Add to Home Screen*; on a computer, the install icon in the address bar. It then opens like any other app, works offline, and syncs whenever your home computer is reachable.

## Everything else works the same

[Google Drive backups](backups.md), [reminder notifications](reminders.md) (they need HTTPS, which Kiri gives you), uploads of big files (sent in 48 MB parts), and **⋯ Settings → Tools → Logs** for [troubleshooting](troubleshooting.md).

| Problem | What to do |
| --- | --- |
| The link shows a Kiri error page | mimnotes or Kiri is stopped: start them, and check the share is **Live** |
| The link changed and the installed app stopped working | Reserve a name (step 5), then install the app again from the new link |
| Very slow, or stops near the end of the month | Kiri's speed limit or monthly allowance: see your plan in Kiri |

Kiri docs: [docs.runkiri.com](https://docs.runkiri.com/) · questions: [github.com/libracoder/kiri/discussions](https://github.com/libracoder/kiri/discussions)
