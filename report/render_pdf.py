"""Renders report.html to Assignment3_Report.pdf (run from anywhere)."""
from pathlib import Path
from playwright.sync_api import sync_playwright
here = Path(__file__).resolve().parent
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page()
    pg.goto((here / "report.html").as_uri()); pg.wait_for_load_state("networkidle")
    pg.pdf(path=str(here / "Assignment3_Report.pdf"), format="A4", print_background=True, prefer_css_page_size=True)
    b.close()
