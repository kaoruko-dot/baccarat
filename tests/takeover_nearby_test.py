#!/usr/bin/env python3
"""방장 이탈 시 자동 위임 · 근처 방(위치) 흐름 검증 — 모의 Firestore."""
import functools
import json
import pathlib
import socketserver
import sys
import threading

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import mock_server  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path("/workspace/browser")
CHROME = "/workspace/.cache/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell"
PORT = 8817
report = {"checks": []}


def check(name, ok, detail=""):
    report["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
    print(("  ✓ " if ok else "  ✗ ") + name + ("" if ok else " — " + str(detail)))
    return bool(ok)


def main():
    mock_server.DOCS.clear()
    handler = functools.partial(mock_server.Handler, directory=str(ROOT))
    class Q(socketserver.ThreadingTCPServer):
        allow_reuse_address = True
        daemon_threads = True
    srv = Q(("127.0.0.1", PORT), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = "http://127.0.0.1:%d/index.html?mock=1" % PORT
    logs = []
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])

        def mk(mob=False, geo=None):
            ctx = b.new_context(viewport={"width": 390 if mob else 1200, "height": 844 if mob else 900},
                                is_mobile=mob, has_touch=mob, locale="ko-KR")
            if geo:
                ctx.grant_permissions(["geolocation"], origin="http://127.0.0.1:%d" % PORT)
                ctx.set_geolocation(geo)
            pg = ctx.new_page()
            pg.on("pageerror", lambda e: logs.append(str(e)))
            pg.on("console", lambda m: logs.append(m.text) if m.type == "error" else None)
            pg.goto(url, wait_until="networkidle")
            pg.wait_for_function("() => window.Online && window.Online.O.user", timeout=15000)
            return ctx, pg

        # ---------- 1. 방장 위임 ----------
        ctxA, A = mk()
        ctxB, B = mk(True)
        A.evaluate("() => window.Online.openLobby('create')")
        A.wait_for_timeout(300)
        A.fill("#roomName", "위임 테스트 방")
        A.click('#onlineBody [data-act="create"]')
        A.wait_for_function("() => window.Online.O.roomId && window.Online.O.room", timeout=15000)
        code = A.evaluate("() => window.Online.O.roomId")
        B.evaluate("(c) => window.Online.joinByCode(c)", code)
        A.wait_for_function("() => (window.Online.O.room.seats || []).length >= 2", timeout=15000)
        A.evaluate("() => window.Online.startGame()")
        B.wait_for_function("() => window.Online.O.phase === 'playing'", timeout=15000)
        check("게임 시작 (방장 A · 참가자 B)", B.evaluate("() => window.Online.O.isHost") is False)

        # A 를 닫아 하트비트를 끊는다
        ctxA.close()
        try:
            B.wait_for_function("() => window.Online.O.isHost === true", timeout=30000)
            check("방장 이탈 → 자동 위임", True)
        except Exception:
            check("방장 이탈 → 자동 위임", False, "30초 안에 위임되지 않음")
        B.wait_for_timeout(1500)
        check("위임 후 새 판 준비 (베팅 단계)", B.evaluate("() => window.__bacc.state && window.__bacc.state.phase") == "betting",
              B.evaluate("() => window.__bacc.state && window.__bacc.state.phase"))
        B.evaluate("() => window.__bacc.place('player')")
        B.evaluate("() => window.__bacc.deal()")
        try:
            B.wait_for_function("() => window.__bacc.state.phase === 'result'", timeout=20000)
            check("위임받은 방장이 판 진행", True)
        except Exception:
            check("위임받은 방장이 판 진행", False)
        B.screenshot(path=str(OUT / "baccarat-host-takeover-mobile.png"))
        ctxB.close()

        # ---------- 2. 근처 방 ----------
        mock_server.DOCS.clear()
        ctxC, C = mk(geo={"latitude": 37.5, "longitude": 127.0})
        C.evaluate("() => window.Online.openLobby('create')")
        C.wait_for_timeout(300)
        C.fill("#roomName", "근처 테스트 방")
        C.click('#onlineBody [data-act="create"]')
        C.wait_for_function("() => window.Online.O.roomId && window.Online.O.room", timeout=15000)
        loc = C.evaluate("() => window.Online.O.room && window.Online.O.room.location")
        check("방 만들기: 대략 위치(소수 3자리) 저장", bool(loc) and len(str(loc.get("lat")).split(".")[-1]) <= 3, loc)

        ctxD, D = mk(True, geo={"latitude": 37.505, "longitude": 127.002})
        D.evaluate("() => window.Online.findNearby()")
        D.wait_for_function("() => window.Online.O.nearbyState !== 'loading'", timeout=15000)
        items = D.evaluate("() => window.Online.nearbyList().map(x => ({ code: x.room.code, label: x.label }))")
        check("📍 근처 방 찾기: 5km 안 방이 거리와 함께 표시", len(items) >= 1 and items[0]["label"], items)
        D.evaluate("() => window.Online.openLobby('join')")
        D.wait_for_timeout(400)
        rows = D.evaluate("() => document.querySelectorAll('#onlineBody .lrow.near').length")
        check("로비에 근처 방 줄 표시", rows >= 1, rows)
        D.screenshot(path=str(OUT / "baccarat-nearby-mobile.png"))
        ctxC.close(); ctxD.close()
        b.close()
    srv.shutdown()
    errs = [l for l in logs if l]
    check("콘솔 오류 0", not errs, errs[:4])
    ok = sum(1 for c in report["checks"] if c["ok"])
    print("\n통과 %d · 실패 %d" % (ok, len(report["checks"]) - ok))
    pathlib.Path("/workspace/baccarat-takeover-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    raise SystemExit(0 if ok == len(report["checks"]) else 1)


if __name__ == "__main__":
    main()
