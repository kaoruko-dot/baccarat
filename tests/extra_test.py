#!/usr/bin/env python3
"""추가 동작 검증 — 베팅 타이머 자동 딜 · 사운드 토글 · 모바일 출목표 시트 · 이어하기 · 튜토리얼 7장."""
import functools
import http.server
import json
import pathlib
import socketserver
import threading

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path("/workspace/browser")
CHROME = "/workspace/.cache/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell"
PORT = 8816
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
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    logs = []
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
        ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                            device_scale_factor=2, locale="ko-KR")
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: logs.append(str(e)))
        pg.on("console", lambda m: logs.append(m.text) if m.type == "error" else None)
        pg.goto("http://127.0.0.1:%d/" % PORT, wait_until="networkidle")
        pg.evaluate("() => localStorage.clear()")
        pg.reload(wait_until="networkidle")
        pg.wait_for_function("() => window.__bacc")

        # 1) 튜토리얼 7장 끝까지
        pg.click('[data-home="guide"]')
        pg.wait_for_timeout(200)
        dots = pg.evaluate("() => document.querySelectorAll('#guideDots i').length")
        for i in range(dots - 1):
            pg.click("#guideNext")
            pg.wait_for_timeout(80)
        last = pg.evaluate("() => document.getElementById('guideNext').textContent")
        check("튜토리얼 %d장 · 마지막 버튼 '시작하기'" % dots, dots == 7 and last == "시작하기", [dots, last])
        pg.click("#guideNext")
        pg.wait_for_timeout(200)
        check("튜토리얼 닫기", pg.evaluate("() => document.getElementById('guideModal').hidden"))

        # 2) 사운드 토글
        pg.click("#homeSettings")
        pg.wait_for_timeout(200)
        pg.click('#soundSeg button[data-v="0"]')
        pg.wait_for_timeout(150)
        check("사운드 끄기", pg.evaluate("() => window.__bacc.S.sound") is False)
        pg.click('#soundSeg button[data-v="1"]')
        pg.wait_for_timeout(150)
        check("사운드 켜기", pg.evaluate("() => window.__bacc.S.sound") is True)
        pg.click("#settingsModal [data-close]")

        # 3) 베팅 타이머 자동 딜
        pg.evaluate("() => { window.__bacc.setTempo('fast'); window.__bacc.S.speed = 8; window.__bacc.startGame({ quick: true }); }")
        pg.wait_for_timeout(500)
        pg.click("[data-zone='player']")
        pg.evaluate("() => { window.__bacc.S.betDeadline = Date.now() + 900; }")
        pg.wait_for_function("() => window.__bacc.state.phase !== 'betting'", timeout=15000)
        check("베팅 시간 초과 → 자동 딜", True)
        pg.wait_for_function("() => !document.getElementById('resultModal').hidden", timeout=20000)

        # 4) 출목표 바텀시트 (모바일)
        pg.click("#btnNextHand")
        pg.wait_for_timeout(300)
        pg.click("#btnAnalysis")
        pg.wait_for_timeout(300)
        opened = pg.evaluate("() => document.getElementById('roadPanel').classList.contains('open') && !document.getElementById('anBackdrop').hidden")
        check("모바일 출목표 시트 열림", opened)
        pg.screenshot(path=str(OUT / "baccarat-road-mobile.png"))
        pg.click("#anClose")
        pg.wait_for_timeout(200)
        check("출목표 닫힘", pg.evaluate("() => !document.getElementById('roadPanel').classList.contains('open')"))

        # 5) 나가기 → 홈 → 이어하기
        pg.click("#btnLeave")
        pg.wait_for_timeout(300)
        check("나가기: 홈으로", pg.evaluate("() => !document.getElementById('home').hidden"))
        quick_title = pg.evaluate("() => document.getElementById('quickTitle').textContent")
        check("홈 카드가 '이어하기'로 바뀜", quick_title == "이어하기", quick_title)
        pg.screenshot(path=str(OUT / "baccarat-home-resume-mobile.png"))
        pg.click("#homeQuick")
        pg.wait_for_timeout(400)
        check("이어하기: 테이블 복귀", pg.evaluate("() => document.getElementById('home').hidden && !!window.__bacc.state"))
        ctx.close()
        b.close()
    srv.shutdown()
    errs = [l for l in logs if l]
    check("콘솔 오류 0", not errs, errs[:4])
    ok = sum(1 for c in report["checks"] if c["ok"])
    print("\n통과 %d · 실패 %d" % (ok, len(report["checks"]) - ok))
    pathlib.Path("/workspace/baccarat-extra-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    raise SystemExit(0 if ok == len(report["checks"]) else 1)


if __name__ == "__main__":
    main()
