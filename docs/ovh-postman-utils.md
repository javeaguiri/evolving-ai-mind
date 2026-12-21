# OVH API with Postman — setup and signing utilities

Use this to explore the OVH Public Cloud API (list images, flavors, SSH keys, quotas)
while setting up the deployment. The terraform provider calls the same endpoints, so
anything you verify here will behave the same in CI.

Base URL (EU accounts): `https://api.ovh.com/1.0` — the same credentials also work on
`https://api.eu.ovhcloud.com` (the v2 API the provider uses for instance creation).
CA accounts: `api.ca.ovh.com`; US: `api.us.ovhcloud.com`.

## 1. Create API credentials

Go to https://www.ovh.com/auth/api/createToken, create an application, and give the
consumer key **GET/POST/PUT/DELETE on both `/cloud/*` and `/v2/publicCloud/*`**
(the v1 API serves reads like flavors/images; the v2 API serves instance creation).
Every save issues a **new Consumer Key** — always copy the newest one.

## 2. Postman environment variables

Create an environment (e.g. `ovh`) with:

| Variable | Value |
|---|---|
| `OVH_APP_KEY` | Application Key |
| `OVH_APP_SECRET` | Application Secret (shown once) |
| `OVH_CONSUMER_KEY` | Consumer Key (shown once) |
| `OVH_TIMESTAMP` | filled automatically by the request below |

## 3. Timestamp request (run first, before each batch)

```
GET https://api.ovh.com/1.0/auth/time
```

No auth headers needed. In its **Tests** tab:

```js
pm.environment.set("OVH_TIMESTAMP", pm.response.text().trim());
console.log("OVH_TIMESTAMP = " + pm.environment.get("OVH_TIMESTAMP"));
```

Re-run it if you get `403` with a signature/time error — the timestamp only stays
valid for a few minutes.

## 4. Collection pre-request script (signs every request)

Put this on the collection so it applies to all requests:

```js
const ak = pm.environment.get("OVH_APP_KEY");
const as = pm.environment.get("OVH_APP_SECRET");
const ck = pm.environment.get("OVH_CONSUMER_KEY");
const ts = pm.environment.get("OVH_TIMESTAMP");

const method = pm.request.method;
const url    = pm.request.url.toString();  // FULL URL incl. query string, exactly as sent
const body   = (pm.request.body && pm.request.body.raw) ? pm.request.body.raw : "";

const sig = "$1$" + CryptoJS.SHA1(as + "+" + ck + "+" + method + "+" + url + "+" + body + "+" + ts);

pm.request.headers.upsert({ key: "X-Ovh-Application", value: ak });
pm.request.headers.upsert({ key: "X-Ovh-Timestamp",   value: ts });
pm.request.headers.upsert({ key: "X-Ovh-Consumer",    value: ck });
pm.request.headers.upsert({ key: "X-Ovh-Signature",   value: sig });
if (body) pm.request.headers.upsert({ key: "Content-Type", value: "application/json" });
```

The signature is `"$1$" + SHA1(appSecret + "+" + consumerKey + "+" + METHOD + "+" +
fullURL + "+" + body + "+" + timestamp)`. The URL in the signature must match the
sent URL byte-for-byte, including the query string.

## 5. Useful calls for this project

Replace `{{PROJECT_ID}}` / `{{REGION}}` (e.g. `UK1`):

```
GET  https://api.ovh.com/1.0/cloud/project/{{PROJECT_ID}}/image?region={{REGION}}   # pick Ubuntu (non-NVIDIA) image -> id = image_id
GET  https://api.ovh.com/1.0/cloud/project/{{PROJECT_ID}}/flavor?region={{REGION}}  # flavor availability/quota -> flavor_name
GET  https://api.ovh.com/1.0/cloud/project/{{PROJECT_ID}}/sshkey                     # registered SSH keys (v1 store)
GET  https://api.ovh.com/1.0/cloud/project/{{PROJECT_ID}}/quota                      # project quota
POST https://api.ovh.com/1.0/cloud/project/{{PROJECT_ID}}/sshkey                       # register a key (v1 store only!)
```

Note: SSH keys registered via the console or this v1 endpoint are **not** visible to
the v2 compute API (`POST /v2/publicCloud/.../compute/instance` rejects them with
`ssh key "<name>" not found`). Terraform therefore manages the deploy key itself
(`ovh_cloud_ssh_key`) from the `SSH_PUBLIC_KEY` secret — don't create it in the console.
