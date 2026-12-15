#!/usr/bin/env python3
"""로컬 정적 서버 + 바카라 화면/동작 검증 (Playwright).

사용: python3 tests/ui_test.py            # 전체
      python3 tests/ui_test.py smoke      # 부팅·콘솔 오류만
"""
import functools
import http.server
import json
import pathlib
import socketserver
import sys
import threading
import time

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path("/workspace/browser")
OUT.mkdir(exist_ok=True)
CHROME = "/workspace/.cache/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell"
PORT = 8811

report = {"checks": [], "errors": []}


def check(name, ok, detail=""):
    report["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
    print(("  ✓ " if ok else "  ✗ ") + name + ("" if ok else " — " + str(detail)))
    return bool(ok)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    handler = functools.partial(Quiet, directory=str(ROOT))
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd


OVERFLOW_JS = """() => {
  const de = document.documentElement;
  const out = { scroll: de.scrollWidth - window.innerWidth, body: document.body.scrollWidth - window.innerWidth, wide: [] };
  document.querySelectorAll('*').forEach(el => {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && (r.right > window.innerWidth + 1.5 || r.left < -1.5)) {
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed' || cs.visibility === 'hidden' || cs.display === 'none') return;
      out.wide.push({ tag: el.tagName, cls: el.className && el.className.toString().slice(0, 40), left: Math.round(r.left), right: Math.round(r.right) });
    }
  });
  out.wide = out.wide.slice(0, 12);
  return out;
}"""


def overflow(page):
    return page.evaluate(OVERFLOW_JS)


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "all"
    httpd = serve()
    base = "http://127.0.0.1:%d/" % PORT
    console = []
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])

            def newpage(w, h, touch=False):
                ctx = b.new_context(viewport={"width": w, "height": h},
                                    device_scale_factor=2,
                                    has_touch=touch, is_mobile=touch)
                pg = ctx.new_page()
                pg.on("console", lambda m: console.append((m.type, m.text)) if m.type == "error" else None)
                pg.on("pageerror", lambda e: console.append(("pageerror", str(e))))
                return ctx, pg

            # ---------- 데스크톱 ----------
            ctx, pg = newpage(1200, 900)
            pg.goto(base, wait_until="networkidle")
            pg.wait_for_timeout(500)
            check("부팅: 홈 화면 표시", pg.evaluate("!document.getElementById('home').hidden"))
            pg.screenshot(path=str(OUT / "baccarat-home-desktop.png"))
            ov = overflow(pg)
            check("데스크톱 가로 넘침 0", ov["scroll"] <= 0 and not ov["wide"], json.dumps(ov)[:400])

            if mode == "smoke":
                raise SystemExit(0)

            # AI 연습 → 설정 → 시작
            pg.click("#homeSolo")
            pg.wait_for_timeout(250)
            check("설정 모달 열림", pg.evaluate("!document.getElementById('settingsModal').hidden"))
            pg.screenshot(path=str(OUT / "baccarat-settings-desktop.png"))
            pg.click("#countSeg button[data-n='4']")
            pg.click("#btnStart")
            pg.wait_for_timeout(700)
            check("게임 시작: 테이블 표시", pg.evaluate("!!window.__bacc.state && window.__bacc.state.phase === 'betting' && window.__bacc.state.seats.length === 4"))
            check("AI 베팅 표시", pg.evaluate("() => { const t = window.__bacc.state; return t.seats.slice(1).some(s => Object.values(s.bets).some(v => v > 0)); }"))
            pg.screenshot(path=str(OUT / "baccarat-table-desktop.png"))

            # 베팅: 1,000칩 × 뱅커
            pg.click("#chipBar [data-chip='1000']")
            pg.click("[data-zone='banker']")
            pg.wait_for_timeout(200)
            bet = pg.evaluate("() => { const me = window.__bacc.state.seats[0]; return me.bets.banker; }")
            check("뱅커 구역 1,000 베팅", bet == 1000, bet)
            pg.screenshot(path=str(OUT / "baccarat-bet-desktop.png"))

            # 딜 (순차 공개: 플레이어 → 뱅커 → 3번째 카드)
            pg.click("#btnDeal")
            pg.wait_for_function("() => window.__bacc.state && window.__bacc.state.phase === 'result'", timeout=20000)
            cards = pg.evaluate("() => { const t = window.__bacc.state; return { p: t.player.length, b: t.banker.length, steps: t.steps.length, phase: t.phase }; }")
            check("카드 딜링 (2~3장씩)", 2 <= cards["p"] <= 3 and 2 <= cards["b"] <= 3, cards)
            pg.wait_for_function("() => !document.getElementById('resultModal').hidden", timeout=20000)
            pg.screenshot(path=str(OUT / "baccarat-deal-desktop.png"))
            check("결과 모달 표시", pg.evaluate("!document.getElementById('resultModal').hidden"))
            pg.screenshot(path=str(OUT / "baccarat-result-desktop.png"))

            # 다음 판 → 출목표
            pg.click("#btnNextHand")
            pg.wait_for_timeout(400)
            pg.click("[data-zone='player']")
            pg.click("#btnDeal")
            pg.wait_for_function("() => !document.getElementById('resultModal').hidden", timeout=20000)
            if pg.evaluate("!document.getElementById('resultModal').hidden"):
                pg.click("#btnNextHand")
                pg.wait_for_timeout(300)
            pg.click("#btnAnalysis")
            pg.wait_for_timeout(400)
            hist = pg.evaluate("() => (window.__bacc.state.history || []).length")
            check("출목표 기록 2판", hist == 2, hist)
            pg.screenshot(path=str(OUT / "baccarat-road-desktop.png"))

            # 설정 모달 닫힘 (✕ · 배경 탭)
            pg.click("#btnSettings")
            pg.wait_for_timeout(200)
            pg.click("#settingsModal [data-close]")
            pg.wait_for_timeout(200)
            check("설정 ✕ 닫힘", pg.evaluate("document.getElementById('settingsModal').hidden"))
            pg.click("#btnSettings"); pg.wait_for_timeout(150)
            pg.mouse.click(20, 400)
            pg.wait_for_timeout(200)
            check("설정 배경 탭 닫힘", pg.evaluate("document.getElementById('settingsModal').hidden"))

            # 튜토리올 · 규칙표
            pg.click("#btnGuide")
            pg.wait_for_timeout(250)
            check("가이드 열림", pg.evaluate("!document.getElementById('guideModal').hidden"))
            pg.screenshot(path=str(OUT / "baccarat-guide-desktop.png"))
            pg.click("#guideNext")
            pg.wait_for_timeout(150)
            check("가이드 2장", pg.evaluate("() => document.querySelectorAll('#guideDots i').length") > 1)
            pg.click("#guideModal [data-close]")
            pg.click("#btnRules")
            pg.wait_for_timeout(250)
            check("규칙표 열림", pg.evaluate("!document.getElementById('rulesModal').hidden"))
            pg.screenshot(path=str(OUT / "baccarat-rules-desktop.png"))
            pg.click("#rulesModal [data-close]")

            # 쿠폰
            pg.click("#btnHome") if not pg.evaluate("!document.getElementById('home').hidden") else None
            pg.wait_for_timeout(200)
            if pg.evaluate("document.getElementById('home').hidden"):
                pg.click("#btnHome")
                pg.wait_for_timeout(250)
            pg.click("#homeCoupons")
            pg.wait_for_timeout(250)
            check("쿠폰함 열림", pg.evaluate("!document.getElementById('couponModal').hidden"))
            before = pg.evaluate("() => window.BaccApp.walletChips()")
            pg.fill("#couponCode", " baccarat10000 ")
            pg.click("#btnCouponUse")
            pg.wait_for_timeout(300)
            after = pg.evaluate("() => window.BaccApp.walletChips()")
            check("쿠폰 BACCARAT10000 (공백·대소문자 무시) +10,000", after - before == 10000, "%s → %s" % (before, after))
            pg.screenshot(path=str(OUT / "baccarat-coupon-desktop.png"))
            pg.fill("#couponCode", "BACCARAT10000")
            pg.click("#btnCouponUse")
            pg.wait_for_timeout(250)
            msg = pg.evaluate("() => document.getElementById('couponMsg').textContent")
            check("같은 쿠폰 재사용 차단", "이미 사용" in msg, msg)
            ctx.close()

            # ---------- 모바일 ----------
            ctx, pg = newpage(390, 844, touch=True)
            pg.goto(base, wait_until="networkidle")
            pg.wait_for_timeout(400)
            pg.screenshot(path=str(OUT / "baccarat-home-mobile.png"))
            ov = overflow(pg)
            check("모바일 홈 가로 넘침 0", ov["scroll"] <= 0 and not ov["wide"], json.dumps(ov)[:400])
            pg.evaluate("() => { window.__bacc.startGame({ quick: true }); }")
            pg.wait_for_timeout(900)
            pg.screenshot(path=str(OUT / "baccarat-table-mobile.png"))
            ov = overflow(pg)
            check("모바일 테이블 가로 넘침 0", ov["scroll"] <= 0 and not ov["wide"], json.dumps(ov)[:400])
            # 가로 넘침: 하단 요소 겹침 확인 (footer vs stage)
            geo = pg.evaluate("""() => {
              const r = id => { const e = document.getElementById(id); return e ? e.getBoundingClientRect() : null; };
              const stage = document.querySelector('.stage').getBoundingClientRect();
              const foot = document.getElementById('bfoot').getBoundingClientRect();
              const helper = document.getElementById('helper').getBoundingClientRect();
              return { stageBottom: stage.bottom, helperTop: helper.top, helperBottom: helper.bottom, footTop: foot.top, vh: window.innerHeight };
            }""")
            check("모바일 세로 배치 겹침 없음", geo["helperTop"] >= geo["stageBottom"] - 2 and geo["footTop"] >= geo["helperBottom"] - 2, geo)
            pg.click("[data-zone='player']")
            pg.wait_for_timeout(150)
            pg.click("#btnDeal")
            pg.wait_for_function("() => !document.getElementById('resultModal').hidden", timeout=20000)
            check("모바일 결과 창", pg.evaluate("!document.getElementById('resultModal').hidden"))
            pg.screenshot(path=str(OUT / "baccarat-result-mobile.png"))
            ctx.close()

            # ---------- 아이패드 ----------
            ctx, pg = newpage(1024, 768, touch=True)
            pg.goto(base, wait_until="networkidle")
            pg.wait_for_timeout(400)
            pg.screenshot(path=str(OUT / "baccarat-home-ipad.png"))
            ov = overflow(pg)
            check("아이패드 홈 가로 넘침 0", ov["scroll"] <= 0 and not ov["wide"], json.dumps(ov)[:400])
            pg.evaluate("() => { window.__bacc.startGame({ quick: true }); }")
            pg.wait_for_timeout(800)
            pg.click("[data-zone='banker']")
            pg.click("#btnDeal")
            pg.wait_for_function("() => !document.getElementById('resultModal').hidden", timeout=20000)
            pg.screenshot(path=str(OUT / "baccarat-result-ipad.png"))
            ov = overflow(pg)
            check("아이패드 가로 넘침 0", ov["scroll"] <= 0 and not ov["wide"], json.dumps(ov)[:400])
            ctx.close()
            b.close()
    finally:
        httpd.shutdown()

    errs = [c for c in console if c[0] in ("error", "pageerror")]
    check("콘솔 오류 0", not errs, errs[:6])
    report["errors"] = errs
    ok = sum(1 for c in report["checks"] if c["ok"])
    print("\n통과 %d · 실패 %d" % (ok, len(report["checks"]) - ok))
    pathlib.Path("/workspace/baccarat-ui-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    sys.exit(0 if ok == len(report["checks"]) else 1)


if __name__ == "__main__":
    main()
