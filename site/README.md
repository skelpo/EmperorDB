# Publishing EmperorDB documentation

The public site builds from a regular checkout. No staging overlay or access to a running database is required. Use Node.js 26 and Python 3.10+.

```sh
node site/sdk-docs.mjs
node site/build.mjs out/site
python3 site/check.py out/site
python3 -m http.server 8080 --bind 127.0.0.1 --directory out/site
```

Set `LEGAL` to the imprint URL for a public build. Publish the contents of the output folder together, including the Markdown files, sitemap, styles and graphics. Verify the served HTML and Markdown against that build.

## Source of each page

- `docs/status.md` is the public status page. Update it in the same change as a capability, verification result or distribution change. Keep future releases under remaining work. Main branch CI reports the latest automated result through the README badge and the status page link.
- `docs/guide.md` and `docs/server.md` follow development. Label changes unavailable in the latest release.
- `docs/releases/<version>/` supplies the public API guide, server guide and exact header. Start a new directory from the matching tag's docs and include/emperordb.h. Preserve the release label and links to current SDK and recovery instructions. Run the examples against the published packages before switching versions.
- `site/languages.mjs` and `site/samples/` drive both the website and generated SDK guides. Check commands with `node site/check-samples.mjs "$LIB"`. Run `sdk/test.sh "$LIB"` separately for record programs and migrations.
- The homepage reads the two JavaScript examples in the README's “A first look” section. Its comparison uses `BENCHMARKS.md` and `integrations/servers/results.md`. Keep measured controls separate from planned workloads.

## Languages

English is at the root, 28 other languages are in their folders (`/de/`, `/ja/`, ...). `site/i18n.mjs` has the list. All pages are built from the same English sources: each sentence is looked up in `site/i18n/<id>.json`. Code, file contents and the C header stay in English.

A new or changed sentence appears in English on all pages until it is translated. The build says how many are missing. To add them:

```sh
LEGAL=https://example.com/imprint node site/build.mjs out/site
node site/i18n.mjs todo de > de.todo     # number, tab, English
node site/i18n.mjs add de de.done        # number, tab, translation
node site/i18n.mjs prune                 # drop translations of sentences that are gone
```

`add` refuses a line whose code, links, numbers or bold marks differ from the English. Build again after changing an English source, because the numbers of the sentences come from the last build.

## When a version ships

Update the version in the site builder, guide generator, status page and installer. Verify both release digests against the published archives, update the header comparison in the SDK workflow and review version-specific assertions in `site/check.py`. Rebuild, run the site checks and try a fresh install on each supported platform. Use `python3 test/package-docs.py out/release` to check links in the packed READMEs. The installer cache is per version.

The released API and the source SDKs have separate release schedules. A source change can update a language guide without changing the published engine version.
