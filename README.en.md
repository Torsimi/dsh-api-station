# API Management Station (dsh-api-station)

[简体中文](README.md)

Connect multiple model gateways to DeepSeek Harness (DSH) and give each API key its own model group. You can keep your everyday models and a backup gateway in separate groups, choose which models each group offers, and switch between them in chat. If you sign in to a New API or Sub2API site, you can also view its balance and request charges from the same panel.

## Install

Requires DeepSeek Harness `>=0.3.0-rc.1` (verified on `0.4.0-rc.1`). Install from GitHub into the `desktop` profile:

```sh
dsh plugin --profile desktop add github:Torsimi/dsh-api-station
```

For a local install, choose the plugin folder under **Plugins → Add plugin**. If you have a `.tgz` archive, extract it and select the `package` folder containing `package.json`. The plugin uses the model transports provided by DSH.

> When you cut a release, attach the same archive twice: as `dsh-api-station-<version>.tgz` and as `dsh-api-station.tgz`. The plugin market resolves updates by the fixed filename `dsh-api-station.tgz` in the latest release, so a version-only attachment leaves installed users without an update prompt.

## Connect a site and start chatting

1. Go to **Settings → API Management Station → Sites and Keys** (「设置 → API管理站 → 站点与密钥」), then connect with the credentials you have.
   - **If you have an API key**, choose **Import Key** (「导入密钥」) and pick an existing site or enter a new site address. For a generic endpoint, select **OpenAI compatible · key only** (「OpenAI 兼容 · 仅密钥」). The plugin uses your key to read the site's model list during import.
   - **To import several keys into one site**, choose **Import Key**, select an existing site, and switch to **Batch Paste** (「批量粘贴」). Paste one key per line (up to 30 per batch). The plugin verifies each key and skips duplicates or keys already stored locally. You can also switch to **Site Account Import** (「站点账号导入」) to read all active existing tokens from a signed-in New API or Sub2API account. Keys already stored locally are skipped, and no site token is modified or deleted.
   - **If you need account features**, choose **Add Site** (「添加站点」), select New API, Sub2API, or auto-detection, and sign in. To get a key for chat, import an existing key or choose **Create Key** (「新建密钥」) on the site card.
2. Open **Groups → Manage Model Group** (「分组 → 管理模型组」), enable the group, and select the models you want in chat. You can name the group after its site or purpose. Gateway groups are also available under **Settings → Models** (「设置 → 模型」).

   The **site token group** badge next to a group title is clickable: on the **Groups** tab, click it to list the groups offered by the signed-in site account. Picking one moves that key's site token to the new group and re-reads its available models.

3. Choose the group and model in the chat picker. If your endpoint only serves `/v1/chat/completions`, first set the key's **API Protocol** (「API 协议」) to **OpenAI Chat Completions** in the group editor.

## Switch the model API address for a site

On the site card, find **Model API Address** (「模型 API 地址」). Pick an existing address and choose **Switch Address** (「切换地址」), or choose **Add API Address → Save and Use** (「添加 API 地址 → 保存并使用」) to enter a backup. Every key on that site uses the selected address for model discovery and chat requests. Sign-in, balance, and billing continue to use the original site address.

If you first imported a New API or Sub2API site in key-only mode, use **Set Site Platform** (「设置站点平台」) to identify it, then sign in for account features. Your existing keys and groups remain available.

## Configure a key or model

- **API Protocol** can be set per key to OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, or Gemini API. The default uses Anthropic Messages for model IDs containing `claude`, Gemini API for IDs containing `gemini`, and OpenAI Responses for all other IDs. The selected address must support the chosen protocol.
- **Site Token Group** (「站点令牌分组」) updates a manageable token on the site and can affect available models, routing, and billing rates. On a group card under **Groups** or **Sites and Keys**, click the site token group badge next to the title to open the list and pick another group. The DSH group name, enabled status, and selected models are saved locally. A manually pasted key without a recognized site token cannot be changed this way; its badge only shows the current state.
- **Replace Key** (「更换密钥」) on a group card under **Sites and Keys** lets you paste a complete new API key and save it. The plugin first verifies the new key against the site and reads its model catalog; a failed check changes nothing. The group name, enabled status, API protocol, per-model parameter overrides, and whichever selected models the new key still serves are kept. Replacing only changes the key stored on this machine; tokens on the site are neither deleted nor modified. If the new key belongs to another recognizable site token, the site token group follows it; otherwise the old token binding is cleared.
- Open **Parameters** (「参数」) on a model to set its display name, maximum output, image input, and reasoning levels. Image input is enabled by default when the upstream does not declare image support, and disabled by default when the upstream explicitly declares it unsupported. Save an override in the model parameters to apply it immediately to the model picker. The model and upstream channel must still support image input for requests to succeed. Chat messages and images go to the selected model API address.

## Set the context window for all gateway models

Open **Usage → Unified Context Window** (「用量 → 统一上下文窗口」), choose a value, and select **Save Context Window** (「保存上下文窗口」). This setting is also available when you connect with only a key.

| Option    | How the window is set                                                                          |
| --------- | ---------------------------------------------------------------------------------------------- |
| Automatic | Uses the plugin's configured window if present. Otherwise, the window is determined per model. |
| Preset    | Choose 128,000, 256,000, 320,000, 512,000, 768,000, or 1,050,000 tokens.                       |
| Custom    | Enter a whole number between 1,024 and 10,000,000 tokens.                                      |

The setting applies across all sites, keys, and models managed by this gateway. Each model's Parameters panel shows the effective window, which also caps the per-model maximum output. The upstream model still enforces its own capacity.

## Check balances, usage, and request failures

- **Balance** is available per site from the sidebar footer or the plugin panel. Set each site's top-up exchange rate to total different currencies in CNY. When some balances are unavailable, the panel shows a subtotal for the available sites and labels previously fetched values.
- **Usage** shows the last 14 days of spending and paginated request details for signed-in sites. See charges, input and output token counts, and duration. Model search and result filters apply to the current page.
- **Top-up** (「充值」) lets you redeem a code, view an invitation code, or open the site's checkout when supported. Complete Sub2API payments and manage packages and subscriptions on the site.
- **Diagnostics** (「诊断」) shows self-checks and recent streaming requests. If a model is missing, use **Refresh Models** (「刷新模型」) on the site card, then check whether the group is enabled and the model is selected.

A key-only connection can serve chat requests. Balance, usage, and top-up require a supported site account. Removing an imported key clears its local entry. Deleting a key that the plugin created can also remove the token from the site. A site card can sign out or delete the site (including the default site) from the bottom action row. Sign-out and deletion clear the local session, keys, and groups and clear the saved default site address, but never delete tokens on the site.

## Data storage and network requests

The plugin stores site sessions and API keys in the DSH credential store. Site addresses, model groups, and the unified context setting are written to `dshapi-fleet*.json` in the DSH data directory. Top-up exchange rates and balance display preferences are stored in the browser. The plugin waits for the DSH credential service before reading keys. Startup reconciliation never deletes keys from the credential store, and it never clears saved groups while the credential service is unavailable or a credential read fails: after an upgrade, reinstall, or an empty group list, saved keys without group records are restored as groups, and refresh summaries count only keys that are actually shown.

Account requests use the original site address. Model discovery and chat use the selected model API address. The site can receive the credentials needed for the request, chat messages, and image attachments. Payments run through the site's own checkout.

## Project and license

This is an unofficial fork of [dsh-api](https://github.com/pscly/dsh-api), originally written by [pscly](https://github.com/pscly) and extended by [Torsimi](https://github.com/Torsimi). Distributed under [GPL-3.0-only](LICENSE).
