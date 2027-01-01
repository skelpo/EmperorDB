"""Check the generated site including local links and Markdown mirrors."""
from html.parser import HTMLParser
from pathlib import Path
import re
import sys
from urllib.parse import urljoin, urlsplit, unquote
from xml.etree import ElementTree

root = Path(sys.argv[1])
origin = "https://emperordb.dev"
locations = [e.text for e in ElementTree.parse(root / "sitemap.xml").iterfind(".//{*}loc")]
assert len(locations) == len(set(locations))
pages = {urlsplit(url).path for url in locations}
assert pages == {"/" + p.parent.relative_to(root).as_posix().strip(".") + ("/" if p.parent != root else "")
                 for p in root.rglob("index.html")}
assert {"/status/", "/docs/", "/server/", "/recovery/"} <= pages
folders = [l for l in re.findall(r'\["[\w-]+", "/([\w-]+)", ', Path("site/i18n.mjs").read_text())]
assert len(folders) == 28
ids = {}
links = set()


class Check(HTMLParser):
    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if "id" in values:
            ids[path].add(values["id"])
        for attr in ("href", "src"):
            if attr in values:
                links.add((path, urljoin(origin + path, values[attr])))


for path in pages:
    folder = root / path[1:]
    ids[path] = set()
    parser = Check()
    parser.feed((folder / "index.html").read_text())
    parser.close()
    assert (folder / "index.md").read_text().startswith("# "), path
    # llms.txt lists the English pages; the other languages have the same pages in their folder.
    if path.split("/")[1] not in folders:
        assert origin + path + "index.md" in (root / "llms.txt").read_text(), path
        assert all(f"/{f}{path}" in pages for f in folders), path
    html = (folder / "index.html").read_text()
    assert "<x-" not in html, path
    assert html.count("rel=alternate hreflang=") == len(folders) + 2 and html.count(" selected>") == 1, path

for src, url in sorted(links):
    link = urlsplit(url)
    if link.netloc != "emperordb.dev":
        continue
    dest = unquote(link.path)
    if dest in pages:
        assert not link.fragment or unquote(link.fragment) in ids[dest], (src, url)
    else:
        assert (root / dest[1:]).is_file(), (src, url)

for page, name in (("docs", "guide"), ("server", "server")):
    md = (root / page / "index.md").read_text()
    assert "Release 0.3.0" in md and "Development branch" not in md
    assert "requestTimeoutMs" not in md and "having:" not in md
    if name == "guide":
        assert Path("docs/releases/0.3.0/emperordb.h").read_text().strip() in md

assert "0.3.0" in (root / "status/index.md").read_text()
print(f"Verified {len(pages)} pages and Markdown copies, checked {len(links)} link references")
