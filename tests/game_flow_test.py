#!/usr/bin/env python3
"""게임 흐름 검증 — 빠른 대전 정산 규칙 · 재베팅/2배/올인 · 10판 매치 결산 · 파산 안내 · 베팅 타이머."""
import functools
import http.server
import json
import pathlib
import socketserver
import sys
import threading

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path("/workspace/browser")
CHROME = "/workspace/.cache/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell"
PORT = 8815
report = {"checks": [], "errors": []}


def check(name, ok, detail=""):
    report["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
    print(("  ✓ " if ok else "  ✗ ") + name + ("" if ok else " — " + str(detail)))
    return bool(ok)


class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def main():
    handler = functools.partial(Q, directory=str(ROOT))
    class S(socketserver.ThreadingTCPServer):
        allow_reuse_address = True
        daemon_threads = True
    srv = S(("127.0.0.1", PORT), handler)
    threads = []
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    base = "http://127.0.0.1:%d/" % PORT
    logs = []
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
        ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                            device_scale_factor=2, locale="ko-KR", timezone_id="Asia/Seoul")
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: logs.append(str(e)))
        pg.on("console", lambda m: logs.append(m.text) if m.type == "error" else None)
        pg.goto(base, wait_until="networkidle")
        pg.evaluate("() => localStorage.clear()")
        pg.reload(wait_until="networkidle")
        pg.wait_for_function("() => window.__bacc")

        # ---------- 1. 빠른 대전: 2,000칩 고정 시작 ----------
        pg.evaluate("() => window.__bacc.startGame({ quick: true })")
        pg.wait_for_timeout(400)
        st = pg.evaluate("() => ({ chips: window.__bacc.state.seats[0].chips, seats: window.__bacc.state.seats.length, quick: window.__bacc.S.quick })")
        check("빠른 대전: 8인 · 2,000칩 시작", st["seats"] == 8 and st["chips"] == 2000 and st["quick"], st)
        pg.evaluate("() => window.__bacc.setTempo('fast')")
        pg.evaluate("() => { window.__bacc.S.speed = 6; }")

        # ---------- 2. 재베팅 / 2배 / 올인 ----------
        pg.evaluate("() => window.__bacc.place('player')")
        pg.wait_for_timeout(150)
        b1 = pg.evaluate("() => window.__bacc.state.seats[0].bets.player")
        pg.click("#btnDouble")
        pg.wait_for_timeout(150)
        b2 = pg.evaluate("() => window.__bacc.state.seats[0].bets.player")
        check("2배: 베팅이 두 배", b2 == b1 * 2, [b1, b2])
        pg.click("#btnClear")
        pg.wait_for_timeout(150)
        check("초기화: 베팅 0", pg.evaluate("() => window.__bacc.state.seats[0].bets.player") == 0)
        pg.click("#btnAllin")
        pg.wait_for_timeout(150)
        allin = pg.evaluate("() => ({ bet: window.__bacc.state.seats[0].bets.player, chips: window.__bacc.state.seats[0].chips })")
        check("올인: 남은 칩 전부 (건 게 없으면 플레이어)", allin["bet"] == 2000 and allin["chips"] == 0, allin)

        # 한 판 진행 → 결과
        pg.click("#btnDeal")
        pg.wait_for_function("() => !document.getElementById('resultModal').hidden", timeout=25000)
        net1 = pg.evaluate("() => window.__bacc.state.seats[0].net")
        check("한 판 정산", isinstance(net1, int), net1)
        pg.click("#btnNextHand")
        pg.wait_for_function("() => window.__bacc.state.phase === 'betting'", timeout=10000)

        # 재베팅: 직전 베팅 재현
        pg.evaluate("() => { const S = window.__bacc.S; }")
        pg.click("#btnRebet")
        pg.wait_for_timeout(200)
        rb = pg.evaluate("() => ({ bet: window.__bacc.state.seats[0].bets.player, chips: window.__bacc.state.seats[0].chips })")
        check("재베팅: 직전 베팅 금액 재현", rb["bet"] > 0, rb)

        # ---------- 3. 빠른 대전 정산 규칙 (번 만큼만 적립) ----------
        wallet0 = pg.evaluate("() => window.BaccApp.walletChips()")
        pg.evaluate("() => { window.__bacc.S.quickCreditedGain = 0; window.BaccApp.walletSet(0); window.__bacc.S.quickBaseWallet = 0; }")
        pg.click("#btnClear")
        pg.evaluate("() => window.__bacc.deal()")
        pg.wait_for_function("() => !document.getElementById('resultModal').hidden", timeout=25000)
        pg.wait_for_timeout(200)
        wallet1 = pg.evaluate("() => window.BaccApp.walletChips()")
        chips1 = pg.evaluate("() => window.__bacc.state.seats[0].chips")
        gain = max(0, chips1 - 2000)
        check("빠른 대전: 잔고 = 번 만큼만 (손해는 반영 안 됨)", wallet1 == gain, {"wallet": wallet1, "chips": chips1, "gain": gain})
        pg.click("#btnNextHand")
        pg.wait_for_timeout(300)
        ctx.close()

        # ---------- 4. 10판 매치 결산 ----------
        ctx = b.new_context(viewport={"width": 1024, "height": 768}, device_scale_factor=2, locale="ko-KR")
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: logs.append(str(e)))
        pg.goto(base, wait_until="networkidle")
        pg.evaluate("() => localStorage.clear()")
        pg.reload(wait_until="networkidle")
        pg.wait_for_function("() => window.__bacc")
        pg.evaluate("() => { window.__bacc.setTempo('fast'); window.__bacc.S.speed = 20; }")
        pg.evaluate("() => { window.__bacc.S.matchHands = 10; window.__bacc.S.count = 3; window.__bacc.startGame(); }")
        pg.wait_for_timeout(300)
        pg.evaluate("() => { window.__bacc.S.chipSel = 100; }")
        for i in range(10):
            pg.evaluate("() => window.__bacc.place('banker')")
            pg.evaluate("() => window.__bacc.deal()")
            try:
                pg.wait_for_function("() => !document.getElementById('resultModal').hidden || !document.getElementById('matchModal').hidden", timeout=25000)
            except Exception:
                break
            if pg.evaluate("() => !document.getElementById('matchModal').hidden"):
                break
            pg.click("#btnNextHand")
            if i < 9:
                try:
                    pg.wait_for_function("() => window.__bacc.state && window.__bacc.state.phase === 'betting'", timeout=10000)
                except Exception:
                    pass
        pg.wait_for_function("() => !document.getElementById('matchModal').hidden", timeout=15000)
        check("10판 매치 결산 창 표시", True)
        pg.wait_for_timeout(300)
        pg.screenshot(path=str(OUT / "baccarat-match-end-ipad.png"))
        rows = pg.evaluate("() => document.querySelectorAll('#matchRanks .res-row').length")
        check("매치 순위 3명", rows == 3, rows)

        # ---------- 5. 파산 → 무료 리필 없음 안내 ----------
        pg.evaluate("() => { document.getElementById('btnMatchHome').click(); }")
        pg.wait_for_timeout(300)
        pg.evaluate("() => { localStorage.setItem('baccarat_chips', '0'); window.BaccApp.walletSet(0); }")
        pg.evaluate("() => { window.__bacc.openHome(); }")
        pg.wait_for_timeout(300)
        pg.click("#homeSolo")
        pg.wait_for_timeout(400)
        if not pg.evaluate("() => !document.getElementById('settingsModal').hidden"):
            pg.evaluate("() => window.BaccApp.openSettings('게임 설정')")
        pg.click("#btnStart")
        pg.wait_for_timeout(500)
        check("파산: 무료 리필 없이 안내 창", pg.evaluate("() => !document.getElementById('refillModal').hidden"))
        pg.screenshot(path=str(OUT / "baccarat-need-chips-ipad.png"))
        has_refill = pg.evaluate("() => !!document.querySelector('#refillModal [data-act=\"refill\"], #btnRefill')")
        check("무료 리필 버튼 없음", not has_refill)
        ctx.close()
        b.close()
    srv.shutdown()
    errs = [l for l in logs if l]
    check("콘솔 오류 0", not errs, errs[:5])
    ok = sum(1 for c in report["checks"] if c["ok"])
    print("\n통과 %d · 실패 %d" % (ok, len(report["checks"]) - ok))
    pathlib.Path("/workspace/baccarat-flow-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    sys.exit(0 if ok == len(report["checks"]) else 1)


if __name__ == "__main__":
    main()
