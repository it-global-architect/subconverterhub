# Third-party software and data

SubconverterHub itself is MIT licensed (see `LICENSE`). Everything in this repository and in
the container image was written for this project, except the npm packages below.

## npm packages (bundled in the image)

| Package | License |
|---|---|
| [express](https://github.com/expressjs/express) and its dependencies | MIT |
| [js-yaml](https://github.com/nodeca/js-yaml) | MIT |
| [axios](https://github.com/axios/axios) and its dependencies | MIT |

Development only (not in the image): [acorn](https://github.com/acornjs/acorn), acorn-walk (MIT).

## Rule lists (downloaded at runtime, not shipped)

The built-in rule lists are **not** included in this repository or in the image. SubconverterHub
downloads them from their public sources when you use them (the factory setup uses a few, the
catalog in `templates/catalog.json` lists more) and keeps a cached copy in your data volume.
The catalog only records names and URLs. The lists belong to their authors:

| Source | License | Used for |
|---|---|---|
| [blackmatrix7/ios_rule_script](https://github.com/blackmatrix7/ios_rule_script) | GPL-2.0 | factory lists: Lan, OpenAI, Claude, Gemini, Copilot, YouTube, Netflix, PrimeVideo, Disney, HBO, Hulu, Spotify, TikTok; catalog entries |
| [ACL4SSR/ACL4SSR](https://github.com/ACL4SSR/ACL4SSR) | CC BY-SA 4.0 | factory lists: ChinaDomain, ChinaCompanyIp; catalog entries |

## Compatibility, not affiliation

SubconverterHub reads the template format of [subconverter](https://github.com/tindy2013/subconverter)
(`surge_ruleset=`, `custom_proxy_group=` lines) and produces configurations for
[Mihomo](https://github.com/MetaCubeX/mihomo) / [OpenClash](https://github.com/vernesong/OpenClash).
It is an independent project: it contains no code or data from these projects and is not
affiliated with or endorsed by them. Names are used only to describe compatibility.
