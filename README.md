# SubconverterHub

**English** | [简体中文](README.zh-CN.md)

A self-hosted subscription hub for **OpenClash** (Mihomo / Clash Meta). Put the subscriptions of
all your proxy providers in one place and give your router **one URL** with a complete,
ready-to-use configuration. One container, one data volume, a web admin in English and Chinese.

SubconverterHub is an independent project. It reads the template format of
[subconverter](https://github.com/tindy2013/subconverter) (`surge_ruleset=` / `custom_proxy_group=`
lines), so existing templates keep working, but it does not use or contain subconverter and is not
affiliated with it.

![Subscription page](docs/screenshots/en-subscription.png)

## Features

- **All providers, one URL.** Fetches each provider's subscription (with the User-Agent it
  needs), tags every node with the provider's prefix, and falls back to the last good copy when a
  provider is down. Traffic and expiry from the subscription are shown per provider.
- **A complete Mihomo config, generated in-process.** Proxies, groups and rules from an editable
  template. No external converter, no online service.
- **Rule lists served from your LAN.** Every list goes to the router as a Mihomo rule-provider from
  this server; public lists (850+ in the catalog) are downloaded, cached and kept up to date by
  SubconverterHub, so the router never needs GitHub.
- **Groups that follow your providers.** Each provider gets an automatic url-test group; adding,
  pausing or removing a provider updates every menu that offers it. A built-in **🛟 Auto Failover**
  group uses your providers in order.
- **Readable node names.** Rename rules (English or Chinese names), flag emoji, duplicates
  numbered; a live preview shows exactly what `/sub` sends.
- **Safe editing.** Every save keeps a backup; any version can be restored. A full **backup &
  restore** moves the whole setup to another machine in one file (optionally encrypted).
- **Bilingual.** Admin UI in English or Simplified Chinese; built-in group names in English or
  Chinese, independently.

## Install

You need Docker. The only setting is the port (8080 below; change the left number to use another one).

```bash
docker run -d --name subconverterhub --restart unless-stopped \
  -p 8080:8080 -v subconverterhub-data:/data \
  ghcr.io/it-global-architect/subconverterhub:latest
```

Or with Docker Compose, save this as `docker-compose.yml` and run `docker compose up -d`:

```yaml
services:
  subconverterhub:
    image: ghcr.io/it-global-architect/subconverterhub:latest
    container_name: subconverterhub
    restart: unless-stopped
    ports:
      - "8080:8080"
    volumes:
      - subconverterhub-data:/data
volumes:
  subconverterhub-data:
```

From source: `git clone https://github.com/it-global-architect/subconverterhub && cd subconverterhub && docker compose up -d --build`.

Images are built for `linux/amd64` and `linux/arm64` (most routers, NAS boxes and Raspberry Pi).

## First run

Open `http://<server>:8080/admin`. A short setup asks for:

1. the **admin language** and the **config language** (the language of the built-in group names in OpenClash);
2. an **admin password** (user name `admin`);
3. how to start: **factory defaults** or **a backup file**;
4. optionally, an **access token** for `/sub`.

![Setup](docs/screenshots/en-setup.png)

Then add your providers on the **Providers** page.

## Use it in OpenClash

1. In OpenClash, open **Config Subscribe** and add a subscription.
2. Paste the URL from the **Subscription** page (`http://<server>:8080/sub`) as the **Subscribe Address**.
3. Turn **Subscribe Convert Online** off: SubconverterHub already returns a finished Mihomo config.
4. Update the subscription. Later changes in SubconverterHub show up on the next update.

## Factory defaults

A fresh install starts with no providers and this setup (names shown in English; the Chinese
config language uses 🚀 节点选择, 🐟 漏网之鱼, 🛟 故障转移, 🇭🇰 香港节点…):

| Group | What it is |
|---|---|
| 🚀 Main Group | your default choice: ALL Servers Auto, Auto Failover, Hong Kong, Japan, each provider, DIRECT |
| 🌍 ALL Servers Auto | fastest server of all providers (url-test) |
| 🛟 Auto Failover | the first provider group that answers, in provider order (fallback) |
| ✔️ *provider* | fastest server of one provider; one group per active provider, created automatically |
| 🇭🇰 Hong Kong Auto, 🇯🇵 Japan Auto | fastest server whose name mentions Hong Kong / Japan (香港, 港, HK, 🇭🇰 / 日本, JP, 🇯🇵…) |
| 🤖 AI | OpenAI / ChatGPT, Claude, Gemini, Copilot, Perplexity, Mistral, Grok, Meta AI, Hugging Face, Midjourney, Poe, Character.AI… |
| 🎬 Streaming | YouTube, Netflix, Prime Video, Disney+, HBO / Max, Hulu, Spotify, TikTok |
| 🎯 Direct | your LAN and China (domains, company IPs, `GEOIP,CN`): DIRECT by default |
| 🐟 Other | everything no rule matched (`[]FINAL`): Main Group by default |

`[]FINAL` is always the last rule and always goes to 🐟 Other; the admin does not let anything
come after it. Edit everything else freely: rename groups, add your own lists and groups.

![Rulesets](docs/screenshots/en-rulesets.png)

## Rule lists

- **Built-in** lists come from a public source (the catalog has about 850 from
  [blackmatrix7](https://github.com/blackmatrix7/ios_rule_script) and
  [ACL4SSR](https://github.com/ACL4SSR/ACL4SSR), or paste any raw list URL). They are downloaded
  at runtime, checked for updates on a schedule (daily by default) and read-only; GitHub URLs fall
  back to jsDelivr mirrors, and a failed download keeps the last good copy.
- **Custom** lists are yours, edited in an assisted table or as text.

Your custom lists come first in the order, so they win over built-in lists; inline rules such as
`[]GEOIP,CN` come last, and `[]FINAL` is the very last rule.

## Node names

Rename files have sections: `[translate]` (aliases => name, longest alias wins), `[replace]`,
`[remove]` and `[options]`. Two are included: `english.txt` (names in English) and `中文.txt`
(names in Chinese). Flag emoji come from `emoji.txt` (countries and common VPN locations, English
and Chinese names). The Node names page previews every node exactly as `/sub` sends it.

![Node names](docs/screenshots/en-names.png)

## Backup & restore

**Backup & restore** (System) exports the whole setup as one file: providers, rename files,
template, every rule list (built-in lists with their current content, so a restore works without
GitHub), settings, and optionally provider caches and the change history. Tick **Encrypt with a
passphrase** for AES-256-GCM. The file holds subscription tokens: keep it private.

Restoring shows what changes first, saves the current data as a snapshot, and applies at once.
A new install can restore during the first-run setup. From the command line:

```bash
docker exec subconverterhub node scripts/backup.js -o - > backup.tar.gz
docker exec -i subconverterhub node scripts/restore.js - --yes < backup.tar.gz
```

## Configuration

Nothing is required. Optional environment variables:

| Variable | Default | What |
|---|---|---|
| `ADMIN_PASS` | none | initial admin password (skips that step of the setup), useful for automation |
| `ADMIN_USER` | `admin` | admin user name |
| `TZ` | `UTC` | time zone for backup file names |
| `BACKUP_KEEP` | `20` | backups kept per file |
| `STALE_DAYS` | `2` | a provider cache older than this is flagged |
| `TRUST_PROXY` | off | `1` behind a reverse proxy (links use `X-Forwarded-*`) |
| `PORT` | `8080` | port inside the container |

Data lives in `/data` (the named volume): `providers.yaml`, `template.toml`, `rules/`, `rename/`,
`emoji.txt`, `settings.json`, `cache/`, `backups/`.

## Updating

```bash
docker pull ghcr.io/it-global-architect/subconverterhub:latest
docker rm -f subconverterhub   # the data volume stays
# run the same docker run command again (or: docker compose pull && docker compose up -d)
```

## FAQ

**Is this subconverter?** No. It is an independent hub that understands subconverter's template
lines and generates Mihomo configs itself.

**Does the router need to reach GitHub?** No. Rule lists are served by SubconverterHub from your
LAN; only SubconverterHub downloads them (with jsDelivr mirrors as fallback).

**A provider sends different servers depending on the app.** Set its User-Agent on the Providers
page (for example `v2rayNG/1.8.5`).

**I changed the config language and my selections in OpenClash reset.** Group names changed, so
OpenClash treats them as new groups. Pick your choices again once.

**How do I change a flag?** Open **Node names → Flag emoji**. Each line is `regex,emoji`: find the
line whose regex matches the place (for example `Hong ?Kong` for Hong Kong) and change the emoji at
its end. Add a new line to give a flag to a place that has none; the first matching line wins.

**Some rules of built-in lists are missing (IP-ASN).** IP-ASN rules need the GeoASN database on
the router, so they are left out by default. If your OpenClash has GeoASN, turn on **Settings →
Keep IP-ASN rules**.

**Can others download my config?** Anyone who can reach `/sub` can. Set an access token in
Settings (or during setup) and do not expose the admin to the internet without HTTPS.

## Development

```bash
npm ci
npm test                     # unit + HTTP tests, i18n catalog checks
node scripts/i18n.js --write # refresh the message catalogs after changing UI text
npm start                    # http://localhost:8080/admin (data in ./data)
```

UI text lives in `public/i18n/en.json` and `public/i18n/zh-CN.json`.

## License

MIT, see [LICENSE](LICENSE). Rule lists are downloaded from their authors at runtime and keep
their own licenses; see [THIRD_PARTY.md](THIRD_PARTY.md).
