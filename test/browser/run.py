"""Browser test: loads the real site against a fake Supabase and a fake figure service.
Run: python3 test/browser/run.py  (screenshots go to test/browser/shots/)"""
import json, base64, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
SITE = ROOT / "site"
SHOTS = Path(__file__).parent / "shots"; SHOTS.mkdir(exist_ok=True)
FAKE = (Path(__file__).parent / "fake-supabase.js").read_text()
CONFIG = "export const CONFIG = { SUPABASE_URL: 'https://fake.supabase.co', SUPABASE_KEY: 'fake-key', FIGURE_SERVICE: 'https://figs.test' };"
# a small chart-like PNG so figures look like figures in screenshots
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
SVG = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200"><rect width="320" height="200" fill="#fff"/><polyline points="20,160 70,140 120,150 170,90 220,100 270,60 300,70" fill="none" stroke="#2348c9" stroke-width="5"/><polyline points="20,170 70,165 120,160 170,150 220,148 270,140 300,138" fill="none" stroke="#999" stroke-width="3"/><text x="16" y="28" font-family="sans-serif" font-size="16" font-weight="700" fill="#222">Fig</text></svg>'
FIGS = {"doi": "10.3389/fneur.2025.001", "status": "ok", "message": "2 figures can be shared.",
  "paper": {"title": "Motor imagery training improves upper-limb recovery after stroke", "authors": "Rossi A, Bianchi B.", "journal": "Frontiers in Neurology", "year": 2025, "pmcid": "PMC123", "firstAuthor": "Rossi", "authorCount": 2},
  "license": {"code": "cc-by", "label": "CC BY", "url": "https://creativecommons.org/licenses/by/4.0/"},
  "figures": [
    {"id": "F1", "label": "Figure 1", "title": "Experimental setup.", "caption": "Experimental setup.", "image": "https://figs.test/image?src=x", "source_image": "https://europepmc.org/articles/PMC123/bin/fig1.jpg", "credit": "Figure 1 · Rossi et al., 2025 · CC BY"},
    {"id": "F2", "label": "Figure 2", "title": "Mu-band ERD.", "caption": "Mu-band ERD.", "image": "https://figs.test/image?src=y", "source_image": "https://europepmc.org/articles/PMC123/bin/fig2.jpg", "credit": "Figure 2 · Rossi et al., 2025 · CC BY"}]}

TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}
errors, failures = [], []

def check(cond, what):
    (print("PASS", what) if cond else (failures.append(what), print("FAIL", what)))

def handle(route):
    url = route.request.url
    if url.startswith("https://cdn.jsdelivr.net/"):
        return route.fulfill(status=200, content_type="text/javascript", body=FAKE)
    if url.startswith("https://fonts."):
        return route.fulfill(status=200, content_type="text/css", body="")
    if url.startswith("https://figs.test/figures"):
        return route.fulfill(status=200, content_type="application/json", body=json.dumps(FIGS))
    if url.startswith("https://figs.test/image"):
        return route.fulfill(status=200, content_type="image/svg+xml", body=SVG)
    if url.startswith("https://sidera.test/"):
        path = url.split("https://sidera.test/")[1].split("#")[0].split("?")[0] or "index.html"
        if path == "config.js":
            return route.fulfill(status=200, content_type="text/javascript", body=CONFIG)
        f = SITE / path
        if f.exists():
            return route.fulfill(status=200, content_type=TYPES.get(f.suffix, "text/plain"), body=f.read_bytes())
        return route.fulfill(status=404, body="")
    return route.abort()

with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page(viewport={"width": 1280, "height": 900})
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: m.type == "error" and errors.append(m.text))
    page.route("**/*", handle)

    page.goto("https://sidera.test/")
    page.evaluate("localStorage.clear()"); page.reload()
    page.wait_for_selector("text=Sign in with your email")
    check(page.locator("text=How Sidera works").is_visible(), "sign-in: rules card shown on the right")
    page.fill("#signin-email", "stranger@gmail.com"); page.click("text=Email me a sign-in link")
    page.wait_for_selector("text=hasn’t been invited")
    check(True, "sign-in: uninvited email gets a clear message")
    page.screenshot(path=str(SHOTS / "1-sign-in.png"))

    page.evaluate("localStorage.setItem('fake-signed-in','1')"); page.reload()
    page.wait_for_selector("text=Welcome to Sidera")
    page.fill("#pf-handle", "lea"); page.fill("#pf-name", "Alessandro Vato"); page.fill("#pf-aff", "Catholic University of America")
    page.select_option("#pf-field", "Brain-computer interfaces")
    page.fill("#pf-orcid", "0000-0002-1825-0098")
    page.click("text=Join Sidera"); page.wait_for_selector("text=isn’t valid")
    check(True, "profile: wrong ORCID check digit caught")
    page.fill("#pf-orcid", "0000-0002-1825-0097")
    page.fill("#pf-bio", "Motor imagery BCIs. See mylab.com")
    page.click("text=Join Sidera"); page.wait_for_selector("text=Links aren’t allowed in profiles")
    check(True, "profile: link in bio blocked")
    page.fill("#pf-bio", "Motor imagery BCIs for stroke rehabilitation.")
    page.click("text=Join Sidera"); page.wait_for_selector("text=already taken")
    check(True, "profile: taken handle explained")
    page.fill("#pf-handle", "alexvato"); page.click("text=Join Sidera")
    page.wait_for_selector("h1:has-text('Latest from the network')")
    page.wait_for_selector("article.post")
    check(page.locator("article.post").count() == 1, "feed shows the seeded post")
    check(page.locator("article.post a[href^='https://doi.org/10.3389']").count() == 1, "DOI in text became a doi.org link")
    check(page.locator("#topMe").inner_text().find("Alessandro Vato") >= 0, "header shows who is signed in")
    check("✓ ORCID iD added" in page.locator("#aside").inner_text(), "right column shows my profile card")

    page.fill("#compose", "Look at https://mylab.com")
    page.wait_for_selector("text=Links aren’t allowed on Sidera")
    check(True, "composer: link warning appears while typing")
    page.fill("#compose", "New paper from the lab, out today. Also see https://doi.org/10.1000/abc")
    page.select_option("#compose-field", "Brain-computer interfaces")
    page.click("button.addpaper"); page.fill("input[aria-label='DOI of the paper']", "https://doi.org/10.3389/fneur.2025.001")
    page.click("text=Find figures"); page.wait_for_selector("text=Pick up to 4 figures")
    page.locator("button.pick").nth(1).click()
    page.wait_for_timeout(300)
    page.screenshot(path=str(SHOTS / "2-composer.png"))
    page.click("button.btn:has-text('Post')")
    page.wait_for_selector("article.post figure")
    first = page.locator("article.post").first
    check(first.locator("figure").count() == 2, "new post shows the 2 picked figures")
    check("Figure 2 · Rossi et al., 2025 · CC BY" in first.inner_text(), "figure credit lines shown")
    check("10.1000/abc" in first.locator("p.text").inner_text() and "doi.org/" not in first.locator("p.text").inner_text(), "doi.org link rewritten to bare DOI")
    check(first.locator("a.paper").count() == 1, "paper card shown")
    check(first.locator("button.chip", has_text="Brain-computer interfaces").count() == 1, "post tagged with its field")
    page.wait_for_selector("#fields button:has-text('Brain-computer interfaces')")
    check(page.locator("#fields button").count() == 3, "Fields list shows All + the 2 fields in use")

    first.locator(".acts button", has_text="♡").click(); page.wait_for_timeout(200)
    check("♥ 1" in first.locator(".acts").inner_text(), "like works")
    first.locator(".acts button", has_text="Reply").click()
    page.wait_for_selector("textarea[aria-label='Reply']")
    page.fill("textarea[aria-label='Reply']", "Thanks for reading! Details in 10.1038/xyz")
    page.click("button.btn:has-text('Reply')"); page.wait_for_selector(".replies article.reply")
    check("Reply · 1" in first.locator(".acts").first.inner_text(), "inline reply appears and count updates")

    page.locator("#fields button", has_text="Neuroengineering").click(); page.wait_for_selector("h1:has-text('Neuroengineering')")
    page.wait_for_timeout(200)
    check(page.locator("article.post").count() == 1, "field filter shows only that field")
    page.locator("#fields button", has_text="All fields").click(); page.wait_for_selector("h1:has-text('Latest from the network')")
    page.wait_for_timeout(200)
    page.locator("article.post .who button.follow").first.click(); page.wait_for_timeout(300)
    page.locator(".tabs button", has_text="Following").click(); page.wait_for_selector("h1:has-text('Following')")
    page.wait_for_timeout(300)
    check(page.locator("article.post").count() == 2, "Following feed: my post + Lea's post")
    check("1following" in page.locator("#aside .stats").inner_text().replace(" ", "").replace("\n", ""), "profile card counts the follow")
    page.locator(".tabs button", has_text="Everyone").click(); page.wait_for_timeout(300)
    page.screenshot(path=str(SHOTS / "3-desktop-feed.png"), full_page=True)

    page.goto("https://sidera.test/#/u/lea"); page.wait_for_selector("h2:has-text('Lea Bianchi')")
    check(page.locator("text=✓ ORCID 0000-0002-1825-0097").count() == 1, "profile page shows ORCID")
    page.goto("https://sidera.test/#/me"); page.wait_for_selector("text=Edit profile")
    page.screenshot(path=str(SHOTS / "4-profile.png"))


    # ---- labs -----------------------------------------------------------
    page.goto("https://sidera.test/#/"); page.wait_for_selector("#aside h3:has-text('Labs')")
    check("Approvals · 0" in page.locator("#aside").inner_text(), "admin sees Approvals in the Labs card")
    page.click("#aside a:has-text('Create a lab')"); page.wait_for_selector("h2:has-text('Create a lab')")
    page.fill("#lf-name", "Neural Engineering Lab"); page.fill("#lf-dept", "Biomedical Engineering")
    page.fill("#lf-desc", "Motor imagery BCIs for stroke rehabilitation. See mylab.com")
    page.click("text=Submit for approval"); page.wait_for_selector("text=Links aren’t allowed. DOIs are fine.")
    check(True, "lab: link in description blocked")
    page.fill("#lf-desc", "Motor imagery BCIs for stroke rehabilitation, see 10.3389/fneur.2025.001.")
    page.click("text=Submit for approval"); page.wait_for_selector("text=Awaiting approval")
    check(page.locator("text=Sidera checks every new lab before it goes live").count() == 1, "lab: new lab waits for approval")
    page.wait_for_selector("#aside a:has-text('Approvals · 1')")
    check("Your lab · awaiting approval" in page.locator("#aside").inner_text(), "Labs card shows my lab is pending")
    page.click("#aside a:has-text('Approvals · 1')"); page.wait_for_selector("h1:has-text('Lab approvals')")
    page.click("button:has-text('Approve')"); page.wait_for_selector("text=Nothing to review")
    check(True, "admin approves the lab")
    page.click("#aside .labcard a.nm"); page.wait_for_selector("text=✓ Verified lab")
    page.fill("#invite-q", "lea"); page.wait_for_selector(".inviter .item:has-text('Lea Bianchi')")
    page.click(".inviter button:has-text('Invite')"); page.wait_for_selector("text=Invitations sent")
    check(page.locator("text=PhD student · waiting").count() == 1, "PI invites Lea as PhD student")
    page.screenshot(path=str(SHOTS / "6-lab-pi.png"), full_page=True)

    page.evaluate("localStorage.setItem('fake-user','u2')"); page.goto("https://sidera.test/#/"); page.reload()
    page.wait_for_selector(".labcard .invite")
    check("invited you as PhD student" in page.locator(".labcard").inner_text(), "Lea sees the invitation in her Labs card")
    check("Approvals" not in page.locator("#aside").inner_text(), "non-admins don't see Approvals")
    page.screenshot(path=str(SHOTS / "7-invitation.png"))
    page.click(".labcard .invite button:has-text('Accept')"); page.wait_for_selector(".labcard li:has-text('PhD student · main lab')")
    check(True, "Lea accepts; lab becomes her main lab")
    page.goto("https://sidera.test/#/all"); page.goto("https://sidera.test/#/"); page.wait_for_selector("article.post")
    page.wait_for_timeout(300)
    check(page.locator("article.post a.labtag:has-text('Neural Engineering Lab')").count() >= 1, "lab name shows next to Lea's posts")
    page.goto("https://sidera.test/#/labs"); page.wait_for_selector(".rowlist .item")
    check("2 members" in page.locator(".rowlist").inner_text(), "labs directory shows 2 members")
    page.goto("https://sidera.test/#/u/lea"); page.wait_for_selector("a.labtag:has-text('Neural Engineering Lab · PhD student')")
    check(True, "profile shows lab and role")
    page.goto("https://sidera.test/#/u/alexvato"); page.wait_for_selector("a.labtag:has-text('Neural Engineering Lab · PI')")
    check(True, "PI's profile shows the lab")
    page.click("a.labtag:has-text('Neural Engineering Lab · PI')"); page.wait_for_selector("text=Your role: PhD student")
    page.click("button:has-text('Leave lab')"); page.click("button:has-text('Confirm leaving')"); page.wait_for_selector("button:has-text('Request to join')")
    check(True, "Lea leaves; can ask to join again")
    page.click("button:has-text('Request to join')"); page.wait_for_selector("text=Waiting for the PI")
    check(True, "Lea asks to join")
    page.evaluate("localStorage.setItem('fake-user','u1')"); page.reload(); page.wait_for_selector("text=Requests to join · 1")
    page.click(".rowlist button:has-text('Approve')"); page.wait_for_timeout(400); page.wait_for_selector("h2:has-text('Neural Engineering Lab')")
    check(page.locator("text=Requests to join").count() == 0 and page.locator(".rowlist .item:has-text('Lea Bianchi')").count() == 1, "PI approves Lea's request")
    page.wait_for_timeout(300)
    page.screenshot(path=str(SHOTS / "8-lab-page.png"), full_page=True)
    page.set_viewport_size({"width": 400, "height": 860}); page.goto("https://sidera.test/#/"); page.wait_for_selector("article.post figure")
    page.wait_for_timeout(300); page.screenshot(path=str(SHOTS / "5-phone.png"))
    b.close()

errors = [e for e in errors if "Failed to load resource" not in e]
check(not errors, "no JavaScript errors" + ("" if not errors else f": {errors}"))
print(f"\n{len(failures)} failures")
sys.exit(1 if failures else 0)
