# dwg-web

Online DWG viewer: upload a DWG or DXF, get a link, view it in the browser. Own converter, file format and WebGL viewer; no Autodesk service is used.

    browser -> POST /api/drawings -> queue -> src/node.js (LibreDWG WASM + src/convert.js) -> .cadb.gz -> /d/<id> -> src/viewer.js

## Run

    npm install
    npm start        # builds the pages, then serves http://127.0.0.1:3000
    npm test

| Setting | Default | |
|---|---|---|
| `PORT`, `HOST` | 3000, 127.0.0.1 | `HOST=0.0.0.0` lets other computers connect |
| `DATA_DIR` | ./data | One folder per drawing: the original, the converted file and its status |
| `MAX_MB` | 200 | Upload limit |
| `TIMEOUT_S` | 300 | Conversion limit |

**There is no login.** Anyone who can reach the server can upload, and anyone with a link can open that drawing. Add authentication and HTTPS before putting it on the internet. Drawings are never deleted automatically: delete their folder in `data/`.

Conversions run one at a time, each in its own process, because a large drawing can need over 3 GB of memory. A restart resumes the queue.

`npm run build` also makes `dist/dwg-viewer.html`, a single offline page that converts inside the browser and uploads nothing. To convert from the command line: `node src/node.js drawing.dwg out.cadb`.

## API

| Request | Result |
|---|---|
| `POST /api/drawings`, body = the file, header `X-File-Name` = URL-encoded name | `201 {id}` |
| `GET /api/drawings/<id>` | `{name, status, error, ahead}`; status is queued, converting, ready or failed |
| `GET /api/drawings/<id>/cadb` | The converted drawing |

## Files

| File | Job |
|---|---|
| server.js | Uploads, conversion queue, pages |
| src/convert.js | Turns DWG entities into lines, triangles and texts. Add new entity types in `draw()` |
| src/snap.js | Object snap |
| src/members.js | Finds the beams and columns beside a slab |
| src/pdf.js | Writes the PDF |
| src/measure.js | Measuring tools and how they are drawn |
| src/format.js | Reads and writes .cadb |
| src/node.js | Command line and backend entry |
| src/job.js, src/worker.js | Runs the same conversion in the browser: in a worker, or in the page where workers are blocked |
| src/viewer.js | Drawing, zoom, picking, snapping, measuring |
| src/walls.js | Finds shear walls: label, outline, dimensions and schedule bar text |
| src/app.js, src/index.html | The page around the viewer |

`head.spaces[0]` is model space; the rest are the sheets, in tab order. A sheet's viewports store only their window, scale and frozen layers, so model geometry is never copied.

Every line keeps the index of its source entity (`owner`), and `head.ents[i]` holds that entity's DWG handle, layer, block name, text and length. Use this link for BBS features.

## Shear walls

Click a wall, its label, a dimension or a bar row to see the wall's size, dimensions, bars and concrete grade. This works for labels like `SW10` or `SW5A` in model space, with outlines drawn as polylines. Bar text is shown exactly as drawn and never interpreted. It is taken only from the table ruled under the wall's own label.

## Known limits

- Rotated and 3D viewports are not drawn; clipped viewports are drawn as rectangles. The viewer says so when a drawing has them.
- A layer frozen in one viewport hides objects on that layer, but not other layers inside a block placed on it.
- Dash lengths are not rescaled per viewport (PSLTSCALE).
- Not drawn: 3D solids, regions, images, OLE objects, wipeouts, tolerances, shapes, unloaded XREFs. The viewer lists what it left out.
- SHX fonts are shown in Arial, so text width can differ slightly from AutoCAD.
- Lineweights are ignored: thin lines are 1 pixel. Polyline widths are drawn.
- Splines stored only as fit points are approximated.
- Hatches always go behind lines; the DWG draw order is not used.

## Licence

The parser, `@mlightcad/libredwg-web`, is GPL-3.0, so this project is too. Before selling a closed-source product, replace the parser (ODA Drawings SDK, or mlightcad's commercial parser) or get legal advice. Only the two places that call `lib.convert()` depend on it.

## Measuring

**Tools** opens the measuring tools: distance, angle, area, coordinates, laser (clear width and height
between the nearest lines) and calibrate. **Object snap** chooses what points snap to, with the same 14 types as AutoCAD; F3 turns snapping on or
off. Arcs are exact, and a dashed line counts as one line. The drawing is flat, so Intersection and
Apparent intersection find the same points.
Hatches, dimensions and leaders are ignored when snapping. Measurements stay until you delete or
clear them, and are not saved. Calibration is remembered per drawing in the browser.
Enter finishes an area, Esc cancels, Delete removes the selected or last measurement.

**Units** starts from the drawing's header, or mm when the dimensions are clearly too large for that
unit. Change it if it is wrong: the bar and member tools depend on it.

## Bars, beams and columns

| Tool | What it does |
|---|---|
| Bar spread | Click a slab's corners. Fills it with bars in one or two directions and gives count, cut lengths, total length, and weight (Ø²/162) if you enter a diameter |
| Repeat a bar | Click a bar, then a line across it. Repeats the bar along that line |
| Beams beside a slab | Click a slab's corners. Lists the beams and columns touching each side, with size and area |

The first bar lies on the edge of the outline. No cover, laps, hooks or bends are included, so click the
outline of the bars, not of the concrete, when cover matters.

Beam and column layers are guessed from their names; change them under the results. Beams must be
100 to 1000 mm wide. Geometry inside blocks is included.

The calculations in `src/cadcraft/` are from
[cadcraft-tool](https://github.com/jsaumil/cadcraft-tool) by Saumil Jain, with its tests.

## Find and PDF

**Find text** searches the model and every sheet, or finds an object by its handle. **PDF of an area**
saves a rectangle as a vector PDF, in colour or black, on A4 to A0. It holds the drawing only, not your
measurements. Characters outside Western European fonts are written as "?", and the page tells you how many.

## Linking a plan to its schedule

Open the plan and choose the schedule under **Wall schedules**. Clicking a wall then also shows that
schedule's bars, and warns when the two sizes differ by more than 1%. Walls are matched by exact
name. Online, links are saved with the plan, so its share link shows them too. The offline page
forgets them when it closes.
