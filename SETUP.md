# Running Sourcetify on a Raspberry Pi 3B+

The Pi only handles small jobs: searches, playlists and lyrics, plus serving the app itself. Songs stream
straight from YouTube, Audius or Internet Archive to whoever is listening, so the Pi never carries audio.
Expect about 40–60 MB of memory and almost no CPU when idle.

> **Keys are off by default.** Anyone who can reach the server can use it. Before exposing it to the
> internet, set `"requireKey": true` in `data/config.json` and restart. Then sign in with the key
> printed on first run (also in `data/owner-key.txt`).

## 1. Install Node.js on the Pi

Use Raspberry Pi OS (64-bit or 32-bit), then:

```sh
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v   # 18 or newer
```

## 2. Copy Sourcetify over

Copy this whole folder to `/home/pi/sourcetify` (for example with WinSCP, or `scp -r`).
You can leave out `data/` if you want a fresh start. Bring `data/` along to keep your accounts and libraries.

## 3. First start: get your key

```sh
cd ~/sourcetify
node server.js
```

The first start creates a user called `owner` and prints its key. The key is also saved in
`data/owner-key.txt`. Sign in with it, then delete that file.

The server also asks your router (by UPnP) to open its port and prints your public address,
for example `http://81.2.3.4:4810`.

Stop it with Ctrl+C. Then make it start by itself on every boot:

```sh
sudo cp sourcetify.service /etc/systemd/system/
sudo systemctl enable --now sourcetify
journalctl -u sourcetify -f      # watch the log
```

If your Pi user isn't called `pi`, change `User=` and `WorkingDirectory=` in `sourcetify.service` first.

## 4. Keys for friends

Each key is its own account, with its own likes, playlists and history.

```sh
node server.js add-user sam       # prints Sam's key
node server.js users              # list everyone
node server.js reset-key sam      # new key; the old one stops working
node server.js remove-user sam
```

You don't need to restart the server after changing users.

## 5. Discord status

On the computer where Discord is open (not the Pi):

1. Install Node.js.
2. Create an application at https://discord.com/developers/applications and name it **Sourcetify**.
   That name appears as "Listening to Sourcetify". Copy its **Application ID**.
3. Download `presence.js` from your server (Settings → Discord status has the link) and run:

```powershell
node presence.js --server http://YOUR-PUBLIC-ADDRESS:4810 --key YOUR_KEY --app YOUR_APPLICATION_ID
```

After the first time, `node presence.js` is enough. The helper saves your settings next to the script.
It shows your song while you play on any device, your phone included.
You can turn sharing off for one device in Settings.

To start it with Windows, put a shortcut to a `.bat` file containing `node C:\path\to\presence.js`
in `shell:startup`.

## Things to know

- **Your connection isn't encrypted.** Over plain `http://`, your key crosses the internet readable to anyone
  on the path (for example, public Wi-Fi). For proper encryption, put the Pi behind a free
  Cloudflare Tunnel or Tailscale. Both work without opening any router port at all. Set `"upnp": false` in
  `data/config.json` when you use one.
- **Guessing keys is slowed down:** 10 wrong keys from one address locks that address out for 15 minutes.
- **Your public address can change.** Most home internet connections get a new IP now and then.
  A free dynamic DNS name (DuckDNS, No-IP) gives you an address that stays the same.
- **If UPnP fails** (it's off on some routers), forward TCP port 4810 to the Pi by hand in your
  router's settings and give the Pi a fixed local IP.
- **Settings** live in `data/config.json`: `port`, `upnp` (true/false) and the users (keys are stored hashed).
