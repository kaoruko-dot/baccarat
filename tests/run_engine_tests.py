#!/usr/bin/env python3
"""바카라 엔진 단위 테스트 실행기 — engine-tests.html 을 브라우저에서 열어 결과를 출력한다."""
import json
import pathlib
import sys

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
PAGE = (HERE / "engine-tests.html").as_uri()

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/workspace/.cache/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell", args=["--no-sandbox"])
    page = browser.new_page()
    errors = []
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(PAGE)
    page.wait_for_function("window.__testResults !== undefined", timeout=15000)
    res = page.evaluate("window.__testResults")
    browser.close()

for line in res["log"]:
    print("  " + line)
print("\n통과 %d · 실패 %d" % (res["pass"], res["fail"]))
if errors:
    print("콘솔 오류:")
    for e in errors:
        print("  ! " + e)
sys.exit(1 if res["fail"] or errors else 0)
