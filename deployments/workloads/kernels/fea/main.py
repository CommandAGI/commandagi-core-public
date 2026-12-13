"""The `fea` kernel's door: the kernel contract (docs/local-platform.md § kernels) over HTTP.

  POST /v1/solve   { inputs: { step: { id, bytes }, study: { id, bytes } },
                     params: { loadCase, size, coarsest?, order, material: { grade, E, nu, yield?, source }, hotspotRadius?,
                               timeout?, outputs? } }
                -> { outputs: { deck, frd, field, log: { id, bytes } }, result: { … fea.solve's result }, ran: { kernel, build } }

`outputs` names the files to send back (all when not given): a sweep that keeps only its finest level's files asks a
coarser level for its log. The answer is written as it is read from the files, never held whole: a 568,000-node
level's files are over 400 MB (CORE-55). With EXIT_WITH_STDIN=1 the kernel exits when its standard input ends: the
host that started it holds that pipe, so the kernel never outlives it.
  POST /v1/quadmesh { inputs: { step: { id, bytes } }, params: { mode?: "quad" | "quad-dominant", size? | density?,
                     subdivisionCheck?, title?, outputs? } }
                -> { outputs: { obj, glb }, result: { … quad.measure's numbers }, ran }   (quad.py: the part's quad mesh
                   from its exact B-rep, by Gmsh's quasi-structured quad mesher; docs/formats.md § the quad mesh export)
  GET  /v1/health -> { kernel: "fea", build }
  GET  /healthz   -> "ok"

`study` is the declared study document as JSON (the SDK's `study` vocabulary). Stateless: an input with an id and no
bytes is answered 422 { error: "needs_bytes", need }; bytes that are not the file their id names are refused (400). A
study the kernel cannot answer as asked is 422 { error: "refused", reason, correction }. One solve at a time: Gmsh is
one process-wide model.
"""
import base64
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fea  # noqa: E402
import quad  # noqa: E402

OPS = ("solve", "quadmesh")

PORT = int(os.environ.get("PORT", "8094"))
HOST = os.environ.get("HOST", "0.0.0.0")
TOKEN = os.environ.get("FEA_TOKEN", "")
MAX_BODY = 256 * 1024 * 1024
LOCK = threading.Lock()
# A multiple of 3: each block's base64 joins the next one's with no padding between them.
CHUNK = 3 * 1024 * 1024


def build_id():
    """A hash of this kernel's source and the versions of the engines it runs: the same build gives the same outputs."""
    h = hashlib.sha256()
    for p in sorted(glob.glob(os.path.join(os.path.dirname(os.path.abspath(__file__)), "*.py"))):
        h.update(os.path.basename(p).encode())
        with open(p, "rb") as f:
            h.update(f.read())
    try:
        out = subprocess.run([fea.CCX, "-v"], capture_output=True, text=True, timeout=30).stdout
        ccx = (re.search(r"Version\s+([\d.]+)", out) or [None, "?"])[1]
    except OSError:
        ccx = "absent"
    h.update(f"ccx {ccx} gmsh {fea.gmsh.__version__}".encode())
    return f"fea-{h.hexdigest()[:12]}", {"ccx": ccx, "gmsh": fea.gmsh.__version__}


BUILD, ENGINES = build_id()


def sha(b):
    return hashlib.sha256(b).hexdigest()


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

    def _authorised(self):
        return not TOKEN or self.headers.get("authorization", "") == f"Bearer {TOKEN}"

    def do_GET(self):
        if self.path == "/healthz":
            body = b"ok"
            self.send_response(200)
            self.send_header("content-type", "text/plain")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if not self._authorised():
            return self._json(401, {"error": "unauthorized"})
        if self.path == "/v1/health":
            return self._json(200, {"kernel": "fea", "build": BUILD, "engines": ENGINES})
        self._json(404, {"error": "no_such_route"})

    def do_POST(self):
        if not self._authorised():
            return self._json(401, {"error": "unauthorized"})
        m = re.fullmatch(r"/v1/([a-z][a-z0-9-]{0,31})", self.path)
        if not m:
            return self._json(404, {"error": "no_such_route"})
        if m.group(1) not in OPS:
            return self._json(404, {"error": "no_such_op", "reason": f"the fea kernel has no op \"{m.group(1)}\": one of {', '.join(OPS)}"})
        n = int(self.headers.get("content-length") or 0)
        if n <= 0 or n > MAX_BODY:
            return self._json(413 if n > MAX_BODY else 400, {"error": "a JSON body of at most 256 MB"})
        try:
            req = json.loads(self.rfile.read(n))
        except ValueError:
            return self._json(400, {"error": "the body is not JSON"})
        inputs, params = req.get("inputs") or {}, req.get("params") or {}
        if m.group(1) == "quadmesh":
            return self._quadmesh(inputs, params)
        need = [k for k in ("step", "study") if not (inputs.get(k) or {}).get("bytes")]
        if [k for k in ("step", "study") if not (inputs.get(k) or {}).get("id")]:
            return self._json(400, {"error": "inputs step and study, each { id, bytes }"})
        if need:
            return self._json(422, {"error": "needs_bytes", "need": need})
        files = {}
        for k in ("step", "study"):
            b = base64.b64decode(inputs[k]["bytes"])
            if sha(b) != inputs[k]["id"]:
                return self._json(400, {"error": f"the bytes of {k} are not the file its id names"})
            files[k] = b
        try:
            study = json.loads(files["study"])
        except ValueError:
            return self._json(400, {"error": "study is the declared study document as JSON"})
        want = params.get("outputs")
        if want is not None and not (isinstance(want, list) and all(isinstance(x, str) for x in want)):
            return self._json(400, {"error": "params.outputs is a list of output names (deck, frd, field, log)"})
        with LOCK, tempfile.TemporaryDirectory(prefix="fea-") as work:
            step = os.path.join(work, "part.step")
            with open(step, "wb") as f:
                f.write(files["step"])
            try:
                out = fea.solve(step, study, params, work)
            except fea.Refused as e:
                return self._json(422, {"error": "refused", "reason": str(e), **({"correction": e.correction} if e.correction else {}),
                                        "ran": {"kernel": "fea", "build": BUILD}})
            except Exception as e:  # noqa: BLE001 - the answer names it; nothing is retried
                traceback.print_exc()
                return self._json(500, {"error": "solve_failed", "reason": f"{type(e).__name__}: {e}", "ran": {"kernel": "fea", "build": BUILD}})
            files = dict(out["outputs"])
            log = os.path.join(work, "ccx.log")
            if os.path.exists(log):
                files["log"] = log
            self._stream({k: p for k, p in files.items() if want is None or k in want}, out["result"])

    def _quadmesh(self, inputs, params):
        step = inputs.get("step") or {}
        if not step.get("id"):
            return self._json(400, {"error": "inputs step, { id, bytes }"})
        if not step.get("bytes"):
            return self._json(422, {"error": "needs_bytes", "need": ["step"]})
        b = base64.b64decode(step["bytes"])
        if sha(b) != step["id"]:
            return self._json(400, {"error": "the bytes of step are not the file its id names"})
        want = params.get("outputs")
        if want is not None and not (isinstance(want, list) and all(isinstance(x, str) for x in want)):
            return self._json(400, {"error": "params.outputs is a list of output names (obj, glb)"})
        title = params.get("title") if isinstance(params.get("title"), str) and params.get("title") else "part"
        with LOCK, tempfile.TemporaryDirectory(prefix="quad-") as work:
            path = os.path.join(work, "part.step")
            with open(path, "wb") as f:
                f.write(b)
            try:
                files, result = quad.run_isolated(path, params, work, title)
            except quad.Refused as e:
                return self._json(422, {"error": "refused", "reason": str(e), "ran": {"kernel": "fea", "build": BUILD}})
            except Exception as e:  # noqa: BLE001 - the answer names it; nothing is retried
                traceback.print_exc()
                return self._json(500, {"error": "quadmesh_failed", "reason": f"{type(e).__name__}: {e}", "ran": {"kernel": "fea", "build": BUILD}})
            self._stream({k: p for k, p in files.items() if want is None or k in want}, result)

    def _stream(self, files, result):
        """200 { outputs: { name: { id, bytes } }, result, ran }, each file's base64 written as it is read."""
        ids = {}
        for name, p in files.items():
            h = hashlib.sha256()
            with open(p, "rb") as f:
                for block in iter(lambda: f.read(CHUNK), b""):
                    h.update(block)
            ids[name] = h.hexdigest()
        tail = ("}, \"result\": " + json.dumps(result) + ", \"ran\": " + json.dumps({"kernel": "fea", "build": BUILD}) + "}").encode()
        heads = [((", " if i else "") + json.dumps(name) + ": {\"id\": \"" + ids[name] + "\", \"bytes\": \"").encode()
                 for i, name in enumerate(files)]
        head = b'{"outputs": {'
        length = len(head) + len(tail) + sum(len(h) + 4 * ((os.path.getsize(p) + 2) // 3) + 2 for h, p in zip(heads, files.values()))
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(length))
        self.end_headers()
        self.wfile.write(head)
        for h, p in zip(heads, files.values()):
            self.wfile.write(h)
            with open(p, "rb") as f:
                for block in iter(lambda: f.read(CHUNK), b""):
                    self.wfile.write(base64.b64encode(block))
            self.wfile.write(b'"}')
        self.wfile.write(tail)


def exit_with_stdin():
    """End this process when its standard input ends: the host that started it holds the other end."""
    try:
        while sys.stdin.buffer.read(65536):
            pass
    finally:
        os._exit(0)


if __name__ == "__main__":
    if os.environ.get("EXIT_WITH_STDIN") == "1":
        threading.Thread(target=exit_with_stdin, daemon=True).start()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"fea kernel {BUILD} ({ENGINES}) on {HOST}:{server.server_address[1]}", flush=True)
    print(f"COMMANDAGI_KERNEL_PORT={server.server_address[1]}", flush=True)
    server.serve_forever()
