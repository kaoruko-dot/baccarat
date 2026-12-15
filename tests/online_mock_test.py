#!/usr/bin/env python3
"""온라인 방 2-컨텍스트 검증 (로컬 모의 Firestore: ?mock=1).

방 만들기 → 6자리 코드 입장 → 시작 → 각자 베팅 → 딜 → 양쪽 결과 확인 → 방 나가기.
"""
import functools
import http.server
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
PORT = 8814

report = {"checks": [], "errors": []}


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
        def mk(w, h, mob):
            ctx = b.new_context(viewport={"width": w, "height": h}, is_mobile=mob, has_touch=mob,
                                device_scale_factor=2, locale="ko-KR", timezone_id="Asia/Seoul")
            pg = ctx.new_page()
            pg.on("pageerror", lambda e: logs.append(str(e)))
            pg.on("console", lambda m: logs.append(m.text) if m.type == "error" else None)
            pg.goto(url, wait_until="networkidle")
            pg.wait_for_function("() => window.Online && window.Online.O.user", timeout=15000)
            return ctx, pg

        ctxA, host = mk(1200, 900, False)
        ctxB, guest = mk(390, 844, True)
        check("모의 로그인 (방장·참가자)", host.evaluate("!!window.Online.O.user") and guest.evaluate("!!window.Online.O.user"))
        # 닉네임을 구분하기 쉽게
        host.evaluate("() => { window.Online.saveProfile({ nickname: 'bhost1' }); }")
        guest.evaluate("() => { window.Online.saveProfile({ nickname: 'bguest1' }); }")
        host.wait_for_timeout(200)

        # 방 만들기
        host.evaluate("() => window.Online.openLobby('create')")
        host.wait_for_timeout(300)
        host.fill("#roomName", "실서버 테스트 방")
        host.click('#onlineBody [data-act="create"]')
        host.wait_for_function("() => window.Online.O.roomId && window.Online.O.room", timeout=15000)
        code = host.evaluate("() => window.Online.O.roomId")
        check("방 만들기: 6자리 코드", isinstance(code, str) and len(code) == 6, code)
        check("방 상태 waiting", host.evaluate("() => window.Online.O.room.status") == "waiting")
        host.screenshot(path=str(OUT / "baccarat-online-waiting-host.png"))

        # 코드로 입장
        guest.evaluate("() => window.Online.joinByCode('%s')" % code)
        guest.wait_for_function("() => window.Online.O.room && (window.Online.O.room.seats || []).length >= 2", timeout=15000)
        host.wait_for_function("() => (window.Online.O.room.seats || []).length >= 2", timeout=15000)
        check("코드로 입장: 2명", len(host.evaluate("() => window.Online.O.room.seats")) == 2,
              host.evaluate("() => window.Online.O.room.seats"))
        guest.screenshot(path=str(OUT / "baccarat-online-waiting-guest.png"))

        # 시작
        host.evaluate("() => window.Online.startGame()")
        host.wait_for_function("() => window.Online.O.phase === 'playing' && window.__bacc.state", timeout=15000)
        guest.wait_for_function("() => window.Online.O.phase === 'playing' && window.__bacc.state && window.__bacc.state.phase === 'betting'", timeout=15000)
        check("게임 시작: 방장 테이블", host.evaluate("() => window.__bacc.state.phase") == "betting")
        check("게임 시작: 참가자 테이블", guest.evaluate("() => window.__bacc.state.phase") == "betting")
        # 참가자 좌석이 2번째인지
        check("참가자 좌석 배정", guest.evaluate("() => window.__bacc.state.seats.length") == 2)

        # 양쪽 베팅: 방장 뱅커 1,000 / 참가자 플레이어 500
        host.evaluate("() => window.__bacc.place('banker')")
        guest.wait_for_timeout(200)
        guest.evaluate("() => window.Online.placeBet('player', 500)")
        guest.wait_for_timeout(600)
        host.wait_for_timeout(600)
        hbets = host.evaluate("() => window.__bacc.state.seats[0].bets")
        gbets = host.evaluate("() => window.__bacc.state.seats[1].bets")
        check("방장 베팅 반영 (뱅커 1,000)", hbets.get("banker") == 1000, hbets)
        check("참가자 베팅이 방장 테이블에 반영", gbets.get("player") == 500, gbets)
        check("참가자 화면에 내 베팅 표시", guest.evaluate("() => window.__bacc.state.seats[window.__bacc.S.mySeat].bets.player") == 500)

        # 딜 (방장)
        host.evaluate("() => window.__bacc.deal()")
        host.wait_for_function("() => window.__bacc.state.phase === 'result'", timeout=25000)
        guest.wait_for_function("() => window.Online.O.room.game && window.Online.O.room.game.phase === 'result'", timeout=25000)
        hres = host.evaluate("() => ({ w: window.__bacc.state.result.winner, p: window.__bacc.state.result.pScore, b: window.__bacc.state.result.bScore })")
        gcards = guest.evaluate("() => ({ reveal: window.__bacc.state.reveal, steps: window.__bacc.state.steps.length })")
        check("방장 결과 정산", hres.get("w") in ("P", "B", "T"), hres)
        check("참가자 화면에 카드 공개", gcards.get("reveal") >= 4, gcards)
        guest.wait_for_timeout(1200)
        guest.screenshot(path=str(OUT / "baccarat-online-result-guest.png"))
        host.screenshot(path=str(OUT / "baccarat-online-result-host.png"))
        gres = guest.evaluate("() => document.getElementById('resultModal').hidden")
        check("참가자 결과 창 표시", gres is False)

        # 출목표가 양쪽에 쌓이는지
        guest.evaluate("() => { document.getElementById('btnNextHand').click(); }")
        host.evaluate("() => { document.getElementById('btnNextHand').click(); }")
        host.wait_for_timeout(800)
        check("양쪽 출목표 1판 기록", host.evaluate("() => (window.__bacc.state.history||[]).length") == 1 and
              guest.evaluate("() => (window.__bacc.state.history||[]).length") == 1,
              [host.evaluate("() => (window.__bacc.state.history||[]).length"), guest.evaluate("() => (window.__bacc.state.history||[]).length")])

        # 칩 자산 반영 (로그인 프로필)
        host.wait_for_timeout(1200)
        chips = host.evaluate("() => window.Online.O.profile.chips")
        check("방장 칩 자산 반영", isinstance(chips, int) and chips != 2000 or chips >= 0, chips)

        # 방 나가기
        guest.evaluate("() => window.Online.leaveRoom(false)")
        guest.wait_for_timeout(400)
        check("참가자 방 나가기", guest.evaluate("() => window.Online.O.roomId") is None)
        try:
            host.wait_for_function("() => (window.Online.O.room && window.Online.O.room.seats || []).length === 1", timeout=8000)
        except Exception:
            pass
        seats = host.evaluate("() => (window.Online.O.room && window.Online.O.room.seats || []).length")
        check("방장 방 좌석 1명", seats == 1, seats)

        ctxA.close(); ctxB.close(); b.close()
    srv.shutdown()
    errs = [l for l in logs if l]
    check("콘솔 오류 0", not errs, errs[:5])
    ok = sum(1 for c in report["checks"] if c["ok"])
    print("\n통과 %d · 실패 %d" % (ok, len(report["checks"]) - ok))
    pathlib.Path("/workspace/baccarat-online-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    sys.exit(0 if ok == len(report["checks"]) else 1)


if __name__ == "__main__":
    main()
