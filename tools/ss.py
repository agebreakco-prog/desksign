#!/usr/bin/env python3
"""Tiny stdlib client for the Sign-Speak v1 API (used to build demo assets).

Key is read from SIGN_SPEAK_API_KEY or ~/.secrets/signspeak.env. Never commit keys.
Usage:
  ss.py gen "text" out.mp4 [avatar] [model]      text -> signing avatar video
  ss.py tr  in.mp4 [model] [out.json]            sign video -> English (+VTT)
  ss.py get <path>                               raw GET, e.g. /usage
"""
import json, os, sys, time, base64, urllib.request, urllib.error

API = "https://api.sign-speak.com/v1"


def key():
    k = os.environ.get("SIGN_SPEAK_API_KEY")
    if k:
        return k
    p = os.path.expanduser("~/.secrets/signspeak.env")
    for line in open(p):
        if line.startswith("SIGN_SPEAK_API_KEY="):
            return line.split("=", 1)[1].strip()
    raise SystemExit("no key")


def req(method, path, body=None, headers=None):
    h = {"Authorization": "Bearer " + key()}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    h.update(headers or {})
    r = urllib.request.Request(API + path if path.startswith("/") else path, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=120) as resp:
            raw = resp.read()
            ct = resp.headers.get("Content-Type", "")
            return json.loads(raw) if "json" in ct else raw
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{e.code} {e.read().decode()[:600]}")


def wait(kind, obj, every=3, limit=600):
    t0 = time.time()
    while obj.get("status") not in ("completed", "failed", "canceled"):
        if time.time() - t0 > limit:
            raise SystemExit("timeout " + json.dumps(obj)[:300])
        time.sleep(every)
        obj = req("GET", f"/{kind}/{obj['id']}")
    return obj


def gen(text, out, avatar="v2-subject-2", model="slg.2.md", bg="#F4F1EA"):
    body = {"model": model, "input": {"text": text}, "avatar": avatar}
    if avatar.startswith("v2-"):
        body.update(background="solid", background_color=bg)
    o = wait("sign/generations", req("POST", "/sign/generations", body))
    if o["status"] != "completed":
        raise SystemExit(json.dumps(o)[:800])
    url = o["output"].get("url") or o["output"].get("download_url")
    with urllib.request.urlopen(url, timeout=300) as r, open(out, "wb") as f:
        f.write(r.read())
    return o


def tr(path, model="iris.5.gaze", fmt="vtt"):
    data = base64.b64encode(open(path, "rb").read()).decode()
    mt = "video/quicktime" if path.endswith(".mov") else "video/mp4"
    o = req("POST", "/sign/translations", {"model": model, "input": {"data": data, "mime_type": mt}, "response_format": fmt})
    return wait("sign/translations", o)


if __name__ == "__main__":
    a = sys.argv[1:]
    if a[0] == "gen":
        o = gen(a[1], a[2], *(a[3:5]))
        print(json.dumps({k: o.get(k) for k in ("id", "status", "usage", "segments", "model")}, indent=1))
    elif a[0] == "tr":
        o = tr(a[1], *(a[2:3]))
        if len(a) > 3:
            json.dump(o, open(a[3], "w"), indent=1)
        print(json.dumps({k: o.get(k) for k in ("id", "status", "text", "usage", "model")}, indent=1))
    elif a[0] == "get":
        print(json.dumps(req("GET", a[1]), indent=1)[:4000])
