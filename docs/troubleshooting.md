# Troubleshooting

[← Back to README](../README.md)

## Start with the Logs

**⋯ Settings → Tools → Logs** shows what the server and your devices noticed, newest first. Filters: **Problems**, **Uploads**, **Player**, **Server only**. **Copy** or **Download** to share it.

Server lines are also in `docker compose logs mimnotes`.

## An upload is stuck or fails

Open Logs → **Uploads**.

| You see | Meaning | Fix |
| --- | --- | --- |
| The device says it started, the server says nothing | The request never reached the app (NPM or Cloudflare held it) | NPM **Advanced** settings in [Setup](setup.md) |
| "failed … HTTP 413" | The proxy refused the size | `client_max_body_size 600m;` in NPM **Advanced** |
| "part … did not get through; trying again" | A dropped connection; it continues by itself | Nothing (it gives up after 6 tries) |
| "has not moved for 30 s" | Slow or lost connection | Check the network |

Big files go up in parts of 48 MB, so Cloudflare's 100 MB limit is not a problem.

NPM's own log (container name from `docker ps`):

```bash
docker exec <npm-container> sh -c 'tail -n 20 /data/logs/proxy-host-*_error.log'
```

## The music stops by itself

Open Logs → **Player** after it happens:

- **"paused by the phone or browser"**: the phone stopped it (screen lock, battery saver, a call).
- **"could not start … blocked playing without a tap"**: the next track could not start while the app was in the background.
- **"signed out"** or **401**: the sign-in ended; sign in again.

## Signed out right after signing in

The app must be opened over **https://**. On plain http browsers drop the sign-in cookie.

## The app still looks old after an update

Turn off **Cache Assets** on the NPM proxy host, then reload. Check that the server has the new version:

```bash
curl -s http://127.0.0.1:3000/sw.js | head -3
```

## Forgot the sign-in password

```bash
rm data/auth.json && docker compose restart mimnotes
```

Then open the app within an hour and make a new one. A lost **Secrets passphrase** cannot be recovered.
