# Five studios, one physical plotting stage

Plotline Studios is one application containing Map Studio, Pattern Studio, Maze Studio, PDF Studio and HPGL
Studio. They share a landing page, navigation and document workspace language.
The Studios server hosts PDF/HPGL and proxies the map composer; IPP intake is
a helper process. Their HTTP document/intent/capability boundary remains useful
for modularity, but does not define separately branded applications or constrain
how the product is packaged.
See [studio navigation](studio-navigation.md) for source-version links and tab reuse.

| Stage | User's decisions | Advance |
| --- | --- | --- |
| Desktop application | Design a vector document | Print via IPP to PDF Studio |
| PDF Studio | Interpret that PDF as pen strokes: inks, fill representation, image/effect policies and intended page placement | Preview pen strokes, then Open plot ↗ |
| MapStudio | Design the map for intended paper and document inks, informed by available supplies | Print: full detail and conversion run as one operation, then open HPGL Studio |
| Pattern Studio | Choose a mathematical family, composition, paper and role inks, seeded from loaded pens | Prepare plot, then Open plot ↗ |
| Maze Studio | Choose a grid, mask, solution stretch, paper and wall/solution inks | Prepare plot, then Open plot ↗ |
| HPGL Studio | Load the planned sheet, verify fit and orientation, match intended inks to actual loaded pens | Plot |

New IPP captures stop after inspection, ready for PDF interpretation. They do not
commit an HPGL draft using unreviewed defaults. The explicit **Preview pen strokes**
action converts the chosen settings and registers the resulting HPGL as one server
operation. **Open plot ↗** enables when both finish and opens HPGL Studio only on
click. It never starts conversion or registration itself. A registration failure
can retry from the retained conversion; viewing a historical preview alone never
replaces today's draft. Existing HPGL jobs and historical automatic-intake receipts
remain available. Earlier job bytes and active physical plot receipts stay immutable.

For a multi-page PDF, click the page number above the preview to choose a
thumbnail. **Preview pen strokes** works on that page only. If it includes
images, choose how to handle them in **Images & effects**. With **Draw with
pens**, use [Image pens](pdf-raster.md#preview-a-page-with-images) to match
the channels to loaded pens or assign them individually.

Select the matching sheet and loading. With **Measure loaded paper first**
checked, each placement uses a fresh reading. Uncheck it to use the selected
sheet profile alone. Choose one action for the whole source page.

| Page placement | Between the sheet edges | Between the printable margins |
| --- | --- | --- |
| Resize and center | **Fit to paper** | **Fit to printable area** |
| Keep the current scale | **Center on paper** | **Center in printable area** |

**Fit to paper** gives equal opposing margins on the sheet. Uneven plotter
margins can give **Fit to printable area** more room. Follow with **Preview
pen strokes**, **Open plot ↗** and **Plot**. The plotter checks the paper
again before drawing. If it changed, reload the intended paper or repeat the fit.

MapStudio already knows its conversion choices. Its normal Print flow does not
stop in PDF Studio. Optional PDF downloads and conversion overrides remain under
PDF & other options. A completed preparation opens the same plot on subsequent
visits; it does not regenerate a PDF merely because the browser reloaded.
Preparation finishes in the map workspace. **Open plot ↗** opens HPGL Studio in
another browser tab, preserving MapStudio's open documents and unsaved edits.

Physical choices must not silently redesign the document. A differently numbered
carousel slot with the same color/diameter is an equivalent assignment. A different
color or diameter offers explicit acceptance on existing paths or a rebuild in
the source authoring or PDF studio. The shared paired pen display shows the difference;
acceptance applies only to the exact selected pen and source requirement. A PDF-derived job retains its planned sheet placement;
HPGL Studio shows the sheet to load rather than a collection of disabled layout
controls. Raw HPGL imports retain their existing placement tools.

## HP 7585B paper and loading

Pick the size once. The menu lists the shorter side first, even after you turn
the sheet. **Across the platen** means the dimension between the rollers.
The other dimension runs along the feed.

| Sheet | Size in inches | Inches across the platen |
| --- | --- | --- |
| Letter | 8.5 × 11 | 11 |
| Tabloid | 11 × 17 | 11 |
| ANSI C | 17 × 22 | 22 |
| ANSI D | 22 × 34 | 22 or 34 |
| ANSI E | 34 × 44 | 34 |
| ARCH C | 18 × 24 | 24 |
| ARCH D | 24 × 36 | 24 or 36 |
| ARCH E | 36 × 48 | 36 |

The [HP 7585B sheet specifications, page 11](https://lastin.dti.supsi.ch/VET/graphics/HP-7585B/5953-9724--02-1984.pdf#page=11)
allow 10½–11¾ or 21½–36½ inches across the platen and 8–48½ inches along
the feed. Neither edge of ARCH A (9 × 12) or ARCH B (12 × 18) fits the rollers.
For both D sizes the shorter edge goes across by default.

Portrait and landscape work on every listed size. In PDF Studio, **Turn sheet**
rotates the sheet and its margins together. **Paper loading** picks which edge
gets the wide margin. Turning Tabloid end for end keeps 11 inches across and
puts the wide margin on the opposite side. In HPGL Studio, **Swap feed edge**
is available for raw HPGL when the other loading fits.

The five Studios and the desktop print queue use a
[shared sheet list](../shared/web/hp7585b-sheets.json) with
[PWG media names](https://ftp.pwg.org/pub/pwg/candidates/cs-pwgmsn21-20230915-5101.1.pdf).
Changing the display unit leaves the list and the drawing dimensions intact.
Saved documents and incoming files can have other sizes. If the sheet cannot
be loaded, select a target size in PDF Studio and check placement before previewing.

## Pen-aware HTTP boundary

Use the existing [v1 PDF/ink/paper contract](../contracts/v1/README.md). The
authoritative payload is **PDF bytes plus a complete print-intent snapshot**:

- `source_sha256` binds intent to the exact PDF.
- Selected pages specify source dimensions, physical scale/offset/rotation and
  the intended sheet/printable-area profile. Preserve whitespace and page origin.
- Logical inks specify stable IDs, colors and known diameters. Two inks can share
  a color with different widths. Carousel revision/slot is historical provenance.
- Optional PDF layer bindings select inks and feature attribution precisely.
- Explicit fill, width and image/effect policies specify the pen interpretation.
  White paint still knocks out underlying strokes without requiring a white pen.

The upstream authoring interface is `GET /api/v1/capabilities`: supported policies,
available inks and paper profiles. Copy selected attributes into the document.
Refresh does not replace existing design choices. Unknown diameters remain
unknown. Paper profiles describe supported/calibrated configurations, not an
assertion that a particular physical sheet is currently loaded.

The implemented map handoff is:

1. Persist a submission UUID, then multipart `POST /api/v1/documents` with
   `document`, `intent` and `Idempotency-Key`. Retain the acknowledged document ID
   and status/review URLs; recover a lost reply through `/api/v1/submissions/{key}`.
   See the [recoverable submission contract](../contracts/v1/submission.md).
2. Await successful inspection, checking the exact source hash and intent.
3. `POST /api/v1/documents/{id}/draft` with the **complete authored intent**.
   MapStudio does not request generic loaded-pen defaults with `{}`.
4. Follow the conversion receipt until it is ready and the same revision's
   registered HPGL jobs are published. Open its HPGL URL. Keep the PDF review URL
   for optional overrides, unsupported-content review and recovery.

Both services persist their own receipts. MapStudio's `/api/prepare` is an
internal authoring endpoint: it saves the recipe, renders a proof if needed and
drives this HTTP sequence in the background. It is idempotent for an identical
recipe and reuses a previous exact-design handoff. Reload and ordinary preview
cancellation do not cancel an explicitly requested preparation. New edits do not
attach older results or navigate away when an older preparation completes.

## Progress and failures

Plotline Studios conversion status includes optional `progress` with `version: 1`,
`phase`, `label`, `completed`, `total`, `unit`, `page_number`, `page_count`,
`updated_at` and phase timing. Terminal conversion status is authoritative;
progress is advisory. Counts have meaning only within their named phase/page.

MapStudio forwards that progress into its single preparation display alongside
its own rendering progress. Its three visible stages are Map detail, Pen paths
and Ready to load. The progress bar is a monotone work estimate, not an elapsed
time prediction. Preparing and receiving documents never starts physical Plot.

Keep clear distinctions between a rejected request, an unsupported conversion,
and a response lost after a request may have committed. Known failures can retry
the saved PDF/intent without re-rendering. Keyed upload acknowledgements recover
automatically by receipt lookup or an exact same-key replay. Older unkeyed uploads
still require PDF Studio recovery. A lost draft response is reconciled only against
the selected conversion with matching source and intent. Preserve newer operator
choices and earlier successful drafts. Never silently choose fallback policies.

## Remaining contract improvements

The existing direct API is sufficient for the streamlined UI. A future single
Plotline Studios submission endpoint could absorb inspection/draft orchestration while
retaining the same intent and the now-implemented upload idempotency key. It
should return the same progress and PDF/HPGL links, including per-page
empty/unsupported outcomes. This combined endpoint is a proposal; upload keys
and receipt lookup are implemented now.

Also useful in a future contract revision: a source-application/recipe backlink,
structured diagnostics distinguishing artwork decisions from physical supply
mismatches, and a schema for the existing progress extension. None requires
coupling the conversion API to map recipes, OSM data, or Map Studio's renderer.
