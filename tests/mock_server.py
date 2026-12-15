"""로컬 테스트용 모의 Firestore + 정적 파일 서버.

실제 Firestore 규칙이 게시되기 전에도 온라인 방 로직(호스트 권한 진행,
비공개 홀카드)을 두 브라우저 컨텍스트로 검증하기 위한 서버.
`?mock=1` 로 접속한 페이지의 online.js 가 HttpBackend 로 이 서버를 쓴다.
"""
import functools
import http.server
import itertools
import json
import socketserver
import threading
import time
import urllib.parse

DOCS = {}
_COUNTER = itertools.count(1)
LOCK = threading.Condition()

# 테스트용 장애 주입: 경합(CONFLICT)·일시 장애(네트워크 오류)를 흉내 낸다
FAULT = {"conflict_path": None, "conflict_left": 0, "fail_path": None, "fail_left": 0}
STATS = {"conflict": 0, "fail": 0, "cas": 0, "tx": 0}


def _norm(path):
    return path.strip("/")


def deep_merge(base, patch):
    out = dict(base) if isinstance(base, dict) else {}
    for k, v in patch.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def set_path(data, dotted, value):
    parts = dotted.split(".")
    cur = data
    for p in parts[:-1]:
        if not isinstance(cur.get(p), dict):
            cur[p] = {}
        cur = cur[p]
    cur[parts[-1]] = value
    return data


def put(path, data):
    with LOCK:
        DOCS[path] = {"data": data, "v": next(_COUNTER)}
        LOCK.notify_all()


def patch_doc(path, data, dotted=False):
    with LOCK:
        cur = DOCS.get(path, {"data": {}, "v": 0})["data"]
        if dotted:
            new = dict(cur)
            for k, v in data.items():
                set_path(new, k, v)
        else:
            new = deep_merge(cur, data)
        DOCS[path] = {"data": new, "v": next(_COUNTER)}
        LOCK.notify_all()
        return new


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, directory=None, **kwargs):
        super().__init__(*args, directory=directory, **kwargs)

    def log_message(self, fmt, *args):
        pass

    # ---- helpers ----
    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        try:
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        return json.loads(self.rfile.read(n) or b"{}")

    def _uid(self):
        return self.headers.get("X-Uid") or ""

    # ---- routes ----
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if not parsed.path.startswith("/__mock/"):
            return super().do_GET()
        q = urllib.parse.parse_qs(parsed.query)
        path = _norm(q.get("path", [""])[0])
        if parsed.path == "/__mock/get":
            with LOCK:
                d = DOCS.get(path)
                return self._json({"data": d["data"] if d else None, "v": d["v"] if d else 0})
        if parsed.path == "/__mock/list":
            coll = _norm(q.get("coll", [""])[0])
            field = q.get("field", ["status"])[0]
            value = q.get("value", ["waiting"])[0]
            out = []
            with LOCK:
                for p, d in DOCS.items():
                    if p.count("/") != 1 or not p.startswith(coll + "/"):
                        continue
                    data = dict(d.get("data") or {})
                    if data.get(field) != value:
                        continue
                    data["id"] = p.split("/", 1)[1]
                    data.setdefault("code", data["id"])
                    out.append(data)
            return self._json({"data": out})
        if parsed.path == "/__mock/doc":
            try:
                v = int(q.get("v", ["-1"])[0])
            except ValueError:
                v = -1
            deadline = time.time() + 2.0
            with LOCK:
                d = DOCS.get(path)
                while d and d["v"] == v and time.time() < deadline:
                    LOCK.wait(max(0.05, deadline - time.time()))
                    d = DOCS.get(path)
                if d is None:
                    return self._json({"v": 0, "data": None})
                if "/hands/" in path:
                    owner = path.rsplit("/", 1)[-1]
                    if self._uid() != owner:
                        return self._json({"error": "permission-denied"}, 403)
                return self._json({"v": d["v"], "data": d["data"]})
        return self._json({"error": "not-found"}, 404)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if not parsed.path.startswith("/__mock/"):
            return self._json({"error": "not-found"}, 404)
        try:
            body = self._body()
        except Exception:
            return self._json({"error": "bad-body"}, 400)
        # path 없이도 쓰는 관리용 엔드포인트 (테스트 장애 주입/집계)
        if parsed.path == "/__mock/fault":
            with LOCK:
                FAULT["conflict_path"] = body.get("conflict_path") or body.get("path") or None
                FAULT["conflict_left"] = int(body.get("conflict") or 0)
                FAULT["fail_path"] = body.get("fail_path") or body.get("path") or None
                FAULT["fail_left"] = int(body.get("fail") or 0)
            return self._json({"ok": True, "data": dict(FAULT)})
        if parsed.path == "/__mock/stats":
            with LOCK:
                return self._json({"ok": True, "data": dict(STATS)})
        path = _norm(body.get("path", ""))
        if not path:
            return self._json({"error": "no-path"}, 400)
        try:
            if parsed.path == "/__mock/set":
                put(path, body.get("data") or {})
                return self._json({"ok": True})
            if parsed.path == "/__mock/merge":
                return self._json({"ok": True, "data": patch_doc(path, body.get("data") or {})})
            if parsed.path == "/__mock/update":
                # 원자적 필드 쓰기: 경합·장애 주입 대상
                with LOCK:
                    if FAULT["fail_left"] > 0 and (FAULT["fail_path"] in (None, path)):
                        FAULT["fail_left"] -= 1
                        STATS["fail"] += 1
                        return self._json({"error": "unavailable"})
                    if FAULT["conflict_left"] > 0 and (FAULT["conflict_path"] in (None, path)):
                        FAULT["conflict_left"] -= 1
                        STATS["conflict"] += 1
                        d = DOCS.get(path)
                        base = dict(d["data"]) if d else {}
                        base["touchedAt"] = time.time()
                        DOCS[path] = {"data": base, "v": next(_COUNTER)}
                        LOCK.notify_all()
                        return self._json({"error": "CONFLICT"})
                STATS["tx"] += 1
                return self._json({"ok": True, "data": patch_doc(path, body.get("data") or {}, dotted=True)})
            if parsed.path == "/__mock/cas":
                # 낙관적 동시성: 읽은 버전과 같을 때만 반영, 아니면 CONFLICT
                with LOCK:
                    STATS["cas"] += 1
                    d = DOCS.get(path)
                    cur_v = d["v"] if d else 0
                    if FAULT["fail_left"] > 0 and (FAULT["fail_path"] in (None, path)):
                        FAULT["fail_left"] -= 1
                        STATS["fail"] += 1
                        return self._json({"error": "unavailable"})
                    if FAULT["conflict_left"] > 0 and (FAULT["conflict_path"] in (None, path)):
                        # 다른 클라이언트가 먼저 썼다: 버전을 올리고 충돌 반환
                        FAULT["conflict_left"] -= 1
                        STATS["conflict"] += 1
                        base = dict(d["data"]) if d else {}
                        base["touchedAt"] = time.time()
                        DOCS[path] = {"data": base, "v": next(_COUNTER)}
                        LOCK.notify_all()
                        return self._json({"error": "CONFLICT"})
                    if int(body.get("v", -1)) != cur_v:
                        STATS["conflict"] += 1
                        return self._json({"error": "CONFLICT"})
                    if "/hands/" in path:
                        owner = path.rsplit("/", 1)[-1]
                        if self._uid() and self._uid() != owner:
                            host_uid = (DOCS.get(path.rsplit("/hands/", 1)[0], {}).get("data") or {}).get("hostUid")
                            if self._uid() != host_uid:
                                return self._json({"error": "permission-denied"}, 403)
                    new = patch_doc(path, body.get("data") or {}, dotted=True)
                    v = DOCS[path]["v"]
                    STATS["tx"] += 1
                return self._json({"ok": True, "v": v, "data": new})
            if parsed.path == "/__mock/join":
                with LOCK:
                    d = DOCS.get(path)
                    if not d:
                        return self._json({"error": "NOT_FOUND"}, 404)
                    data = d["data"]
                    seat = body.get("seat") or {}
                    seats = list(data.get("seats") or [])
                    if any(s.get("uid") == seat.get("uid") for s in seats):
                        return self._json({"ok": True, "data": data})
                    if data.get("status") == "playing":
                        return self._json({"error": "MID_GAME"}, 409)
                    if len(seats) >= int(data.get("maxPlayers") or 8):
                        return self._json({"error": "FULL"}, 409)
                    used = {s.get("seat") for s in seats}
                    free = 0
                    while free in used:
                        free += 1
                    seat = dict(seat, seat=free)
                    data = dict(data, seats=seats + [seat])
                    DOCS[path] = {"data": data, "v": next(_COUNTER)}
                    LOCK.notify_all()
                    return self._json({"ok": True, "data": data})
            if parsed.path == "/__mock/leave":
                with LOCK:
                    d = DOCS.get(path)
                    if not d:
                        return self._json({"ok": True, "data": None})
                    data = dict(d["data"])
                    uid = body.get("uid")
                    data["seats"] = [s for s in (data.get("seats") or []) if s.get("uid") != uid]
                    humans = [s for s in data["seats"] if not s.get("isBot")]
                    if data.get("hostUid") == uid and humans:
                        data["hostUid"] = humans[0]["uid"]
                        data["hostName"] = humans[0].get("name")
                    if not humans:
                        data["status"] = "ended"
                    DOCS[path] = {"data": data, "v": next(_COUNTER)}
                    LOCK.notify_all()
                    return self._json({"ok": True, "data": data})
            if parsed.path == "/__mock/reset":
                with LOCK:
                    DOCS.clear()
                    FAULT.update({"conflict_path": None, "conflict_left": 0, "fail_path": None, "fail_left": 0})
                    for k in STATS:
                        STATS[k] = 0
                return self._json({"ok": True})
        except Exception as exc:  # pragma: no cover
            return self._json({"error": str(exc)}, 500)
        return self._json({"error": "not-found"}, 404)


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def handle_error(self, request, client_address):
        pass


def serve(root, port=8801):
    handler = functools.partial(Handler, directory=str(root))
    srv = Server(("127.0.0.1", port), handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv


if __name__ == "__main__":
    import pathlib
    import sys

    root = pathlib.Path(__file__).resolve().parent.parent
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8801
    srv = serve(root, port)
    print(f"mock server on http://127.0.0.1:{port} (root={root})")
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        srv.shutdown()
