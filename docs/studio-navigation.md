# Plotline studio navigation

Plotline is the shared application name. The controller executable, API request
header, state directories and systemd unit keep their existing Plotline Studios names;
this UI change does not rename storage or the CUPS printer.

| Address on dev.iac.jonh.net:9191 | Purpose | Header |
| --- | --- | --- |
| `/` | Studio overview and workflow arrows | Plotline Studios, violet |
| `/map` | Design geography, composition and inks | Map Studio, green |
| `/patterns` | Design mathematical patterns and role inks | Pattern Studio, rose |
| `/mazes` | Design mazes, masks and solutions | Maze Studio, teal |
| `/pdf` | Interpret PDF artwork as pen strokes | PDF Studio, blue |
| `/hpgl` | Match physical pens and run the plot | HPGL Studio, amber |

The studio name leads the header and browser title; Plotline is the smaller brand.
Each studio has a matching letter favicon and a header switcher. The landing
page has its own four-tile favicon and connected, curved workflow arrows. Wide
**Prepare plot** arrows lead Map/Pattern/PDF → HPGL; lighter **Edit Source** arrows return
upstream. The dashed Map → PDF route uses Map's **PDF conversion settings** label.
Its tooltip explains the optional conversion adjustments: single/multiple-pass
strokes, thin-letter recovery and hatching for filled shapes, without changing
map geography or composition. Already-drawn hatch lines are not PDF area fills.
The cards reflow vertically on narrow screens and the arrows follow their edges.
The narrow diagram keeps the primary preparation and intake arrows; optional
conversion and source-return links remain available inside each Studio.
An inbound **Print from an app** arrow leads into PDF Studio, with **System print
dialog · IPP** below it. Its tooltip names the currently advertised printer,
**Plotline Studios HP7585**, and explains that the artwork arrives for review.
PDF and HPGL share the vertical floating
preview toolbar styling. No navigation action starts physical plotting.

## Browser tabs and source versions

Ordinary Studio links reuse an open browser tab and select the requested
document inside it. This preserves unsaved recipes and undo history.

**Can't find the other tab?** If the browser keeps the current tab in front,
click **Open here** in the five-second notice. Plotline opens the same
drawing, page or source version in a new tab in your current window. Future
links to that Studio from other Plotline tabs go to the new copy. This also
works with the Studio switcher and Plotline home.

The older copy stays open with its own work. Focusing or reloading it leaves
the new choice in place. If you close the new tab, Plotline can reuse a tab
opened since that choice or open a fresh one. It leaves the older copy alone.
Each Studio has its own preference on this browser and site. Your browser
controls the final placement and focus of new tabs. If it blocks **Open
here**, allow new tabs and retry. The previous choice stays in effect.

### How tab reuse works

The switcher, Studio logo, landing page cards and **Open plot** share this
behavior. The logo and **Plotline home** switcher entry reuse the landing tab
or open it separately, keeping the current editor open. Completing a slow
preparation leaves focus where it is until you click **Open plot**.
Ctrl/Cmd and middle clicks keep their normal browser behavior. If the initial
launch of a missing Studio is blocked, a same-tab link remains available.

Use the same origin for all Studios. BroadcastChannel discovers tabs and
delivers requests with acknowledgements, even between independently opened
tabs. A short discovery check handles clicks just after page load. The
recipient queues requests until its workspace has loaded. Tabs with an
older, incompatible protocol ask for a reload.

Plotline uses native named-window focus only with a verified same-origin
reference. Looking up a name learned only through BroadcastChannel could
create a duplicate. Related windows register with each other on startup,
discovery, handoff and heartbeat. Firefox can change a tab's opener on reuse,
so a bounded search of the retained references recovers parents, children
and siblings after reload. Related tabs can also communicate via postMessage.

After an acknowledged handoff without focus, the sender waits briefly and
checks that it still has focus and the request is current. Only then does it
offer **Open here**. The clicked link opens the exact requested URL and
establishes a new window reference. The browser keeps the preferred window
name per destination in local storage. Window names survive reloads.
Discovery and direct window references both respect the choice, even when
older tabs send fresh heartbeats.

### Source versions

**Edit source** selects the editable source document, preserving an already-open
working copy. Separate **View source map/PDF version** links open the exact recipe
snapshot that generated the plot. If the existing document has changed, the
snapshot opens as a separate internal tab marked “source version.”

Map's optional `authoring` print-intent record contains:

- `application`, `url`, and `recipe_hash`: existing exact source-snapshot identity.
- `document_id`: stable saved Map document identity, when one exists.
- `document_revision`: present only when the prepared recipe exactly matches that
  saved revision. Unsaved edits on a named Map keep its ID and their own exact hash.

The preparation request validates saved identity/revision before passing this
metadata through PDF conversion to HPGL. Reusing an immutable print receipt keeps
its original ancestry, even if another named Map has identical content. Older
receipts remain unchanged: without a stable document ID, **Edit map** opens the
recorded snapshot instead of guessing a saved document by name. An expired or
missing source snapshot reports unavailable; it never silently substitutes the
latest map. PDF conversions retain authoring metadata when their recipe changes.

## Service routing and old addresses

Pattern Studio is hosted directly by the Studios server at `/patterns`. Its
browser worker generates bounded native paths; `tools/pattern_pdf.py` uses the
existing Python PDF environment to export them. Named documents, thumbnails and
immutable source snapshots live under the controller state directory's
`patterns/` subtree. `pattern-studio` authoring records use the same source
identity fields as maps. HPGL's material-substitution action opens a separate
source pattern with the proposed inks, preserving other working documents.

Map remains its own Python service. The controller proxies `/map` and `/map/*`
to `PLOTLINE_MAP_UPSTREAM`, default `http://127.0.0.1:9193`. The configured upstream
must be a loopback HTTP origin. Requests retain browser Host/Origin; Map still
rejects foreign-origin writes. The proxy sets `/map` as the forwarded prefix;
Map assets, artifact links and API requests then use that prefix. Shared assets
are served from the controller root. Keep `shared/web` and the v1 print-intent
schema synchronized between the current separate driver and cartographer branches.

`/#job-id` and `/?recipe=…#job-id` bookmarks redirect to `/hpgl` with their query
and hash intact. Old receipt URLs normalize to the current Plotline origin.
The old Map address at port 9193 remains usable. Its browser storage has a separate
origin: after reload, **Move open documents** copies its workspace (including
unsaved drafts) to the shared address, preserving existing drafts and leaving the
original tab unchanged. Nothing is deleted automatically. Saved server documents
are available from either address. The old Map transfer uses the print client's
configured public server origin; its receiver accepts only the matching old Map
origin. `PLOTLINE_MAP_PUBLIC_URL` defaults to the canonical dev `/map` address for
new source links.

## Verification

Tests start isolated stores and fixtures; none contact stain or send a real plot.
Prepare the converter and boundary PDF fixture as in the main README, and install
`controller`'s Playwright dependencies and the shared Lite Python environment
in `.venv`. All components are in one checkout; run from its root:

```sh
node controller/scripts/studio-tabs-smoke.mjs
# Optional second engine, after `npx --prefix controller playwright install firefox`:
PLOTLINE_BROWSER=firefox node controller/scripts/studio-tabs-smoke.mjs
# Native tab selection, using an ordinary Firefox installation, not Playwright's:
PLOTLINE_FIREFOX_BINARY=/path/to/firefox \
  node --experimental-websocket controller/scripts/studio-focus-firefox.mjs
cargo test --locked --manifest-path controller/Cargo.toml
cargo build --locked --manifest-path controller/Cargo.toml
PLOTLINE_TEST_BINARY="$PWD/controller/target/debug/plotline-studios" \
  node controller/scripts/studio-navigation-smoke.mjs
PLOTLINE_TEST_BINARY="$PWD/controller/target/debug/plotline-studios" \
  node controller/scripts/pdf-workspace-smoke.mjs
PLOTLINE_BINARY="$PWD/controller/target/debug/plotline-studios" \
  node controller/scripts/hpgl-workspace-smoke.mjs
```

The cross-studio check exercises real PDF conversion and source metadata, Map's
proxy origin checks, three-tab reuse/reload, dirty documents, exact snapshots,
legacy HPGL bookmarks and Map workspace transfer, mobile layout, and blocked-popup
fallback. Screenshots/logs go into ignored `build/`. Map preparation unit tests
also check immutable source lineage. Development deployment uses the guarded
`controller/scripts/dev-server.py run` in isolated state; stop it after testing. Preserve active map workers when
restarting `plotline-cartographer`.

Validated 2026-11-04: 59 controller unit tests, 41 Map preparation/printing/document
tests, the combined navigation check, PDF/HPGL workspace checks, general preview
browser checks and the complete fake-plotter suite passed. The controller was
merged with the concurrent PDF raster-rendering work before the final navigation
and PDF workspace runs. The deployed site also passed a read-only round trip from
a retained HPGL drawing through its PDF recipe to its exact Map snapshot. No
physical plotting, saved recipe edits or new conversions were used for deployment
verification.

The standalone tab check covers independent launches, landing navigation,
workspace preservation, reload, startup queues, lost acknowledgements,
dismissal, blocked popups and closed-tab replacement. It checks **Open here**
on a drawing and an exact source version, including keyboard activation,
late replies, repeated announcements and a fallback without BroadcastChannel.

Playwright verifies document handoffs and tab counts. Its Firefox build
overrides focus and visibility. The stock Firefox BiDi test uses real pointer
clicks and checks foreground selection in all 12 directions between four tabs
before and after reload. It also simulates a focus refusal across two browser
windows, checks the new tab belongs to the requesting window and verifies the
next click selects it even after the older tab regains focus.

Validated the independent-tab regression in Chromium and Firefox, and the real
PDF/Map/HPGL workflow in Chromium. The optional standalone Firefox run tests
navigation without taking responsive screenshots; an exploratory full Firefox
run stalled while resizing the Map screenshot viewport. The existing Chromium
mobile checks remain enabled. This change does not alter preview layout.
