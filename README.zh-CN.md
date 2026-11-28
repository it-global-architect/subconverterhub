# SubconverterHub

[English](README.md) | **简体中文**

一个自托管的订阅中枢，专为 **OpenClash**（Mihomo / Clash Meta）设计。把所有机场的订阅集中到一处，
给路由器**一个链接**，得到一份完整、开箱即用的配置。一个容器、一个数据卷，管理界面支持中文和英文。

SubconverterHub 是一个独立项目。它可以读取 [subconverter](https://github.com/tindy2013/subconverter)
的模板格式（`surge_ruleset=` / `custom_proxy_group=` 行），现有模板可以继续使用；但它既不使用也不包含
subconverter，与其没有任何关联。

![订阅页面](docs/screenshots/zh-CN-subscription.png)

## 功能

- **所有订阅，一个链接。** 按每个订阅源需要的 User-Agent 拉取订阅，给每个节点加上订阅源前缀；
  订阅源无法访问时自动使用上一次的可用缓存。每个订阅源都会显示订阅中的流量和到期信息。
- **在本地直接生成完整的 Mihomo 配置。** 节点、分组和规则都来自可编辑的模板。无需外部转换器或在线服务。
- **规则列表由局域网提供。** 每个列表都以 Mihomo rule-provider 的形式由本服务器提供给路由器；公共列表
  （目录中有 850 多个）由 SubconverterHub 下载、缓存并保持更新，路由器完全不需要访问 GitHub。
- **分组跟随订阅源变化。** 每个订阅源自动拥有一个 url-test 分组；添加、停用或删除订阅源时，所有提供它的
  菜单都会同步更新。内置的 **🛟 故障转移**分组按顺序使用你的订阅源。
- **清爽的节点名称。** 重命名规则（中文或英文名称）、国旗 emoji、重名自动编号；实时预览与 `/sub` 的输出完全一致。
- **放心编辑。** 每次保存都会自动备份，任何版本都可恢复。完整的**备份与恢复**可以用一个文件（可加密）把整套配置迁移到另一台机器。
- **双语。** 管理界面可选简体中文或英文；内置分组名称也可独立选择中文或英文。

## 安装

需要 Docker。唯一需要关心的设置是端口（下例为 8080；修改左边的数字即可换成其他端口）。

```bash
docker run -d --name subconverterhub --restart unless-stopped \
  -p 8080:8080 -v subconverterhub-data:/data \
  ghcr.io/it-global-architect/subconverterhub:latest
```

或者使用 Docker Compose：把下面内容保存为 `docker-compose.yml`，然后运行 `docker compose up -d`：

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

从源码运行：`git clone https://github.com/it-global-architect/subconverterhub && cd subconverterhub && docker compose up -d --build`。

镜像支持 `linux/amd64` 和 `linux/arm64`（大多数路由器、NAS 和树莓派）。

## 首次运行

打开 `http://<服务器>:8080/admin`，简短的初始设置会询问：

1. **管理界面语言**和**配置语言**（内置分组在 OpenClash 中显示的名称语言）；
2. **管理密码**（用户名为 `admin`）；
3. 初始配置：**出厂默认配置**或**从备份文件恢复**；
4. 可选：为 `/sub` 设置**访问令牌**。

![初始设置](docs/screenshots/zh-CN-setup.png)

之后在**订阅源**页面添加你的订阅。

## 在 OpenClash 中使用

1. 在 OpenClash 中打开**配置订阅**（Config Subscribe），添加一个订阅。
2. 把**订阅**页面上的链接（`http://<服务器>:8080/sub`）粘贴为**订阅地址**（Subscribe Address）。
3. 关闭**在线订阅转换**（Subscribe Convert Online）：SubconverterHub 返回的已经是完整的 Mihomo 配置。
4. 更新订阅。之后在 SubconverterHub 中的修改会在下次更新时生效。

## 出厂默认配置

全新安装时没有任何订阅源，预置以下配置（这里显示中文配置语言的名称；英文配置语言使用 🚀 Main Group、
🐟 Other、🛟 Auto Failover、🇭🇰 Hong Kong Auto……）：

| 分组 | 说明 |
|---|---|
| 🚀 节点选择 | 默认选择：自动选择、故障转移、香港、日本、各订阅源、DIRECT |
| 🌍 自动选择 | 所有订阅源中最快的节点（url-test） |
| 🛟 故障转移 | 按订阅源顺序，使用第一个可用的订阅源分组（fallback） |
| ✔️ *订阅源* | 单个订阅源中最快的节点；每个启用的订阅源自动生成一个 |
| 🇭🇰 香港节点、🇯🇵 日本节点 | 名称中含有香港 / 日本（香港、港、HK、🇭🇰 / 日本、JP、🇯🇵……）的最快节点 |
| 🤖 AI 服务 | OpenAI / ChatGPT、Claude、Gemini、Copilot、Perplexity、Mistral、Grok、Meta AI、Hugging Face、Midjourney、Poe、Character.AI…… |
| 🎬 流媒体 | YouTube、Netflix、Prime Video、Disney+、HBO / Max、Hulu、Spotify、TikTok |
| 🎯 全球直连 | 局域网和国内（域名、国内公司 IP、`GEOIP,CN`）：默认 DIRECT |
| 🐟 漏网之鱼 | 所有规则都没匹配到的流量（`[]FINAL`）：默认走节点选择 |

`[]FINAL` 始终是最后一条规则，并且始终指向 🐟 漏网之鱼；管理界面不允许在它之后添加任何规则。其余内容
都可以自由修改：重命名分组、添加自己的列表和分组。

![规则集](docs/screenshots/zh-CN-rulesets.png)

## 规则列表

- **内置**列表来自公共来源（目录中约有 850 个，来自 [blackmatrix7](https://github.com/blackmatrix7/ios_rule_script)
  和 [ACL4SSR](https://github.com/ACL4SSR/ACL4SSR)，也可以粘贴任意原始列表链接）。它们在运行时下载，按计划检查
  更新（默认每天一次），并且为只读；GitHub 链接会回退到 jsDelivr 镜像，下载失败时保留上一次的可用版本。
- **自定义**列表由你自己编写，可用辅助表格或纯文本编辑。

自定义列表排在最前，因此优先于内置列表；`[]GEOIP,CN` 这类内联规则排在最后，`[]FINAL` 永远是最后一条。

## 节点名称

重命名文件分为几个段落：`[translate]`（别名 => 名称，最长的别名优先）、`[replace]`、`[remove]` 和
`[options]`。自带两个文件：`english.txt`（英文名称）和 `中文.txt`（中文名称）。国旗 emoji 来自 `emoji.txt`
（覆盖各国家和地区以及常见节点城市，支持中英文名称）。“节点名称”页面会按 `/sub` 的输出预览每个节点。

![节点名称](docs/screenshots/zh-CN-names.png)

## 备份与恢复

**备份与恢复**（系统分类下）可以把整套配置导出为一个文件：订阅源、重命名文件、模板、所有规则列表（内置列表
连同当前内容一起保存，恢复时无需访问 GitHub）、设置，以及可选的订阅源缓存和修改历史。勾选**使用密码短语加密**
即可使用 AES-256-GCM 加密。文件中含有订阅令牌，请妥善保管。

恢复前会先列出改动内容，当前数据会先保存为快照，恢复后立即生效。全新安装可以在初始设置中直接恢复。命令行方式：

```bash
docker exec subconverterhub node scripts/backup.js -o - > backup.tar.gz
docker exec -i subconverterhub node scripts/restore.js - --yes < backup.tar.gz
```

## 配置

无需任何配置。可选的环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `ADMIN_PASS` | 无 | 初始管理密码（可跳过初始设置中的密码步骤），便于自动化部署 |
| `ADMIN_USER` | `admin` | 管理员用户名 |
| `TZ` | `UTC` | 备份文件名使用的时区 |
| `BACKUP_KEEP` | `20` | 每个文件保留的备份数 |
| `STALE_DAYS` | `2` | 订阅源缓存超过此天数即标记为过期 |
| `TRUST_PROXY` | 关闭 | 位于反向代理之后时设为 `1`（链接使用 `X-Forwarded-*`） |
| `PORT` | `8080` | 容器内部端口 |

数据保存在 `/data`（命名数据卷）中：`providers.yaml`、`template.toml`、`rules/`、`rename/`、`emoji.txt`、
`settings.json`、`cache/`、`backups/`。

## 升级

```bash
docker pull ghcr.io/it-global-architect/subconverterhub:latest
docker rm -f subconverterhub   # 数据卷会保留
# 再次运行同样的 docker run 命令（或：docker compose pull && docker compose up -d）
```

## 常见问题

**这是 subconverter 吗？** 不是。这是一个独立的订阅中枢，能读取 subconverter 的模板行，并自己生成 Mihomo 配置。

**路由器需要访问 GitHub 吗？** 不需要。规则列表由 SubconverterHub 在局域网内提供；只有 SubconverterHub
需要下载它们（并有 jsDelivr 镜像作为备用）。

**机场会根据客户端下发不同的节点。** 在“订阅源”页面为它设置 User-Agent（例如 `v2rayNG/1.8.5`）。

**更改配置语言后，OpenClash 中的选择被重置了。** 分组名称变了，OpenClash 会把它们当成新分组。重新选择一次即可。

**如何更换国旗？** 打开**节点名称 → 国旗 emoji**。每行格式为 `正则,emoji`：找到正则匹配该地区的那一行
（例如香港对应 `香港|Hong ?Kong`），修改行末的 emoji 即可。没有国旗的地区可以新增一行；按从上到下第一条匹配的行生效。

**内置列表中的部分规则（IP-ASN）不见了。** IP-ASN 规则需要路由器上有 GeoASN 数据库，因此默认会被去掉。
如果你的 OpenClash 已启用 GeoASN，请在**设置 → 保留 IP-ASN 规则**中开启。

**别人能下载我的配置吗？** 能访问 `/sub` 的人都可以。请在“设置”（或初始设置）中设置访问令牌，并且不要在没有
HTTPS 的情况下把管理界面暴露到公网。

## 开发

```bash
npm ci
npm test                     # 单元测试、HTTP 测试和翻译目录检查
node scripts/i18n.js --write # 修改界面文字后刷新翻译目录
npm start                    # http://localhost:8080/admin（数据在 ./data）
```

界面文字在 `public/i18n/en.json` 和 `public/i18n/zh-CN.json` 中。

## 许可证

MIT，见 [LICENSE](LICENSE)。规则列表在运行时从原作者处下载，并保留各自的许可证；见 [THIRD_PARTY.md](THIRD_PARTY.md)。
