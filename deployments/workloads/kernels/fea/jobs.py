"""The job door of a tool's container on Cloudflare (docs/next/serverless.md § B, the containers): one tool call a
container, started by a request, answered by polls, its answer read once and the container stopped.

Why a door of its own: a Cloudflare container runs while its Durable Object is active; the process inside does not
keep it alive. So a call of minutes is not one held request: the object starts the call here, polls it from an alarm
(which keeps it active), copies the answer to R2 when it is done and stops the container.

The same file runs in each image of the engineering worker (`fea`, `kicad`, `router`; their Dockerfiles copy it):

  POST /jobs            the request's body, kept as a file; the tool runs on it      -> 202 { id }
  GET  /jobs/<id>       { state: running | done | failed, seconds, cpuSeconds, peakBytes, baseBytes, memTotal,
                          exit?, error?, answerBytes? }
  GET  /jobs/<id>/answer  the answer's bytes, as the tool wrote them
  GET  /selfcheck       the image's own proof, run now: { ok, seconds, output }
  GET  /healthz         "ok" once the tool's own server (if any) answers

The tool is one of (environment):
  JOB_COMMAND   a JSON argv: the request's path and the answer's path are added; exit 0 is done
  JOB_FORWARD   the base URL of a server in this container (a kernel's: POST /v1/<op>): the request is POSTed to it at
                the path the call's `x-job-path` header names, and the answer is the reply's body (exit = HTTP status)
  JOB_SERVE     a JSON argv started first (the tool's own server, as the fea kernel's main.py), waited for at
                JOB_HEALTH
  SELFCHECK     a JSON argv: the image's proof
Memory and CPU are the instance's (/proc/meminfo, /proc/stat), sampled every 0.2 s while a job runs: a container is
one tool call, so the instance's peak is the call's peak. Standard library only.
"""
import json
import os
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("JOB_PORT", "8080"))
WORK = os.environ.get("JOB_DIR", "/tmp/jobs")
JOBS = {}
SERVER = None


def argv(name):
    v = os.environ.get(name)
    return json.loads(v) if v else None


def mem():
    """(total, used) bytes of the instance: used is MemTotal less MemAvailable (the cache it may drop is free)."""
    info = {}
    with open("/proc/meminfo") as f:
        for line in f:
            k, v = line.split(":", 1)
            info[k] = int(v.split()[0]) * 1024
    return info["MemTotal"], info["MemTotal"] - info.get("MemAvailable", info.get("MemFree", 0))


def busy_seconds():
    """CPU-seconds the instance has spent busy since it started (every core), from /proc/stat."""
    with open("/proc/stat") as f:
        parts = [int(x) for x in f.readline().split()[1:]]
    idle = parts[3] + (parts[4] if len(parts) > 4 else 0)
    return (sum(parts[:8]) - idle) / os.sysconf("SC_CLK_TCK")


def wait_for(url, seconds):
    until = time.time() + seconds
    while time.time() < until:
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status == 200:
                    return True
        except OSError:
            time.sleep(0.25)
    return False


def run(job, request, answer, path):
    total, base = mem()
    job.update(memTotal=total, baseBytes=base, peakBytes=base)
    cpu0, t0 = busy_seconds(), time.time()
    done = threading.Event()

    def sample():
        while not done.wait(0.2):
            job["peakBytes"] = max(job["peakBytes"], mem()[1])
            job["seconds"] = round(time.time() - t0, 1)

    threading.Thread(target=sample, daemon=True).start()
    try:
        if os.environ.get("JOB_FORWARD"):
            with open(request, "rb") as body:
                req = urllib.request.Request(os.environ["JOB_FORWARD"].rstrip("/") + path, data=body, method="POST",
                                             headers={"content-type": "application/json",
                                                      "content-length": str(os.path.getsize(request))})
                try:
                    r = urllib.request.urlopen(req, timeout=None)
                except urllib.error.HTTPError as e:
                    r = e
                with open(answer, "wb") as out:
                    while block := r.read(1 << 20):
                        out.write(block)
                job["exit"] = r.status
        else:
            with open(os.path.join(os.path.dirname(answer), "stderr"), "wb") as err:
                p = subprocess.run(argv("JOB_COMMAND") + [request, answer], stdout=err, stderr=subprocess.STDOUT)
            job["exit"] = p.returncode
            if p.returncode:
                with open(os.path.join(os.path.dirname(answer), "stderr"), "rb") as err:
                    job["error"] = err.read()[-4000:].decode("utf8", "replace")
        job["state"] = "done" if job["exit"] in (0, 200) else "failed"
    except Exception as e:  # noqa: BLE001 - the poll names it
        job.update(state="failed", error=f"{type(e).__name__}: {e}\n{traceback.format_exc()[-2000:]}")
    finally:
        done.set()
        job["peakBytes"] = max(job["peakBytes"], mem()[1])
        job["seconds"] = round(time.time() - t0, 1)
        job["cpuSeconds"] = round(busy_seconds() - cpu0, 1)
        if os.path.exists(answer):
            job["answerBytes"] = os.path.getsize(answer)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _json(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parts = self.path.strip("/").split("/")
        if self.path == "/healthz":
            ok = not os.environ.get("JOB_HEALTH") or wait_for(os.environ["JOB_HEALTH"], 0.5)
            return self._json(200 if ok else 503, {"ok": ok})
        if self.path == "/selfcheck":
            t0 = time.time()
            p = subprocess.run(argv("SELFCHECK"), capture_output=True, text=True)
            return self._json(200, {"ok": p.returncode == 0, "seconds": round(time.time() - t0, 2),
                                    "output": (p.stdout + p.stderr)[-6000:]})
        if len(parts) >= 2 and parts[0] == "jobs" and parts[1] in JOBS:
            job = JOBS[parts[1]]
            if len(parts) == 2:
                return self._json(200, {k: v for k, v in job.items() if not k.startswith("_")})
            if parts[2:] == ["answer"] and job["state"] != "running" and os.path.exists(job["_answer"]):
                self.send_response(200)
                self.send_header("content-type", "application/octet-stream")
                self.send_header("content-length", str(os.path.getsize(job["_answer"])))
                self.end_headers()
                with open(job["_answer"], "rb") as f:
                    while block := f.read(1 << 20):
                        self.wfile.write(block)
                return
        self._json(404, {"error": "no_such_route"})

    def do_POST(self):
        if self.path != "/jobs":
            return self._json(404, {"error": "no_such_route"})
        n = int(self.headers.get("content-length") or 0)
        id_ = uuid.uuid4().hex[:12]
        folder = os.path.join(WORK, id_)
        os.makedirs(folder)
        request, answer = os.path.join(folder, "request"), os.path.join(folder, "answer")
        with open(request, "wb") as f:
            left = n
            while left > 0:
                block = self.rfile.read(min(left, 1 << 20))
                if not block:
                    break
                f.write(block)
                left -= len(block)
        job = JOBS[id_] = {"id": id_, "state": "running", "seconds": 0, "_answer": answer}
        threading.Thread(target=run, args=(job, request, answer, self.headers.get("x-job-path") or "/"), daemon=True).start()
        self._json(202, {"id": id_})


if __name__ == "__main__":
    if argv("JOB_SERVE"):
        SERVER = subprocess.Popen(argv("JOB_SERVE"))
    os.makedirs(WORK, exist_ok=True)
    print(f"job door on :{PORT}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
