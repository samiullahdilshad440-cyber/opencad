# Example: 40' × 68' (10 marla) double-storey house

This example tests the app on a real architectural brief. The brief was a reference sheet with a ground floor plan, a first floor plan and a 3D front elevation. The whole drawing is made only from command-line input, the way a student would type it, and it covers both the 2D plans and the 3D model.

| File | What it is |
|---|---|
| `house-10-marla.scr` | The drawing as a script, one command-line entry per line (3,884 entries) |
| `house-10-marla-plans.pdf` | Both plans plotted to A3 by the built-in PDF writer, with the 3D layers frozen |

**Run it:** type `SCRIPT` in the app and pick `house-10-marla.scr`. It takes about 2 s and creates 682 objects:
- ground floor plan at x 0'–40'
- first floor plan at x 60'–100'
- 3D model at x 120'–160'

To see only the model, run `-LAYER` › `Freeze` › `A-*`, then `VSCURRENT` › `Realistic`, then pick SW Isometric on the ViewCube. To see only the plans, freeze `3D-*` instead.

The generator lives in `packages/cad-core/test/house/house10marla.ts`. `packages/cad-core/test/house.test.ts` runs the script through the command engine and checks the following:
- No entry is rejected.
- Every layer has the expected number of objects.
- Every solid is watertight and has the right volume.
- The heights are right: walls 10', storey 10'-6", stair tower top 29'-6".
- The `.scr` file is up to date with the generator.

## Commands used

- **Setup:** `UNITS` (Architectural, so input and output are in feet-inches), `-LAYER` (New, Color, Set, Freeze, with `A-*` wildcards).
- **2D:** `RECTANG`, `LINE`, `ARC` (Center), `TEXT`, `DIMLINEAR` (with architectural ticks).
- **3D:** `ELEVATION` sets the base height; `EXTRUDE` turns rectangles into wall, slab and step solids.
- **Settings:** the system variables `DIMSCALE`, `DIMTSZ`, `DIMTXT`, `DELOBJ`, `ELEVATION`, typed at the Command prompt.

Coordinates are typed as AutoCAD accepts them, e.g. `18'7-1/2",21'6"`.

## What the app could not do at first (now added)

| Needed for this drawing | Added |
|---|---|
| Feet-inch input (`13'6"`, `18'7-1/2"`) and output (`13'-6 1/2"`) | Architectural/engineering length parser and formatter; `UNITS` command; coordinates, Dynamic Input and status bar follow LUNITS |
| Room names | `TEXT` (DTEXT: each Enter starts a new line, an empty line ends it) |
| Dimensions | `DIMLINEAR` (Horizontal/Vertical/Text options; DIMSCALE, DIMTXT, DIMASZ, DIMTSZ, DIMEXO, DIMEXE, DIMGAP) |
| Walls, slabs and stairs in 3D | `EXTRUDE` for closed polylines, rectangles, polygons, circles and ellipses; new `PRISM` solid; `ELEVATION`; `DELOBJ` |
| Setting variables by name | `SETVAR`, or just type the variable name (`DIMSCALE`, `ELEVATION`…) |
| Running a prepared drawing | `SCRIPT` (.scr) |
| Hiding groups of layers | Wildcards in `-LAYER` (`A-*`, `3D-*`) |

Bugs this test found and fixed:
- **Zoom Extents** counted frozen layers. Right after a large script it also used the renderer's half-built chunks, so the view missed most of the drawing.
- **Cloud save** returned 400 for any drawing that contained an extruded solid. The protocol schema didn't know the new solid type.
- **DXF export** repeated the same "3D solids exported as edge lines" warning once per solid. It now reports one line with a count.
- **SCRIPT** started while another command was waiting for input fed the script's lines to that command. It now cancels the active command first, as scripts always start at the Command prompt.

## Changes from the reference sheet, and why

The reference is a concept image. Its room sizes don't add up to the 40' plot width, several labels are garbled, and the two plans are at different scales (1/8" and 1/6"). The design was redrawn so that every dimension closes exactly:

- **Walls:** exterior 9", interior 4½". Storey height 10'-6": 10' walls plus a 6" slab. Door heads at 7', window sills at 3'.
- **Ground floor footprint:** the house is 36' × 40'-6" between a 17'-6" front setback (two-car porch and lawn) and a 10' backyard. A 4' open sideway runs along the left from front to back. The right side is a zero-setback shared wall, so nothing opens onto it.
- **Ground floor rooms:**
  - Master bedroom and bedroom 2, each with an attached bath.
  - Drawing room / baithak with its own front door and an attached WC.
  - Dining, kitchen, family lounge, a family entrance off the porch, a dog-leg stair, and an OTS (ventilation shaft) that lights the lounge.
  - Laundry and washroom in the backyard.
- **First floor:**
  - Bedrooms 3, 4, 5 and 6, each with an attached bath.
  - Kitchen, family lounge, lobby, the same OTS, and a front balcony over the porch.
- **Roof:** a 3' parapet and an 8' stair tower (mumty).
- **Combined rooms:** the reference shows a separate prayer room and store. They don't fit alongside four bathrooms on a 36'-wide footprint, so the plan merges them into the dining/lounge zone.

## Known limits (shown honestly)

- **Wall junctions:** walls are drawn as rectangles, so at T-junctions a face line runs through the joint. A wall object or `TRIM` cleanup would remove it.
- **Dimensions:** they are exploded geometry (lines and text), not associative dimension objects. Those need `DIMSTYLE` and dimension entities.
- **Text:** left-justified only. Labels are centred by estimating the text width.
- **Solids:** openings in walls are made by splitting walls into pieces, plus a lintel and sill, because solids have no booleans yet (`SUBTRACT` needs the B-rep kernel in docs/SPEC-ADDENDUM.md). Extruded profiles cannot have holes, so slabs are pieced around the stair and OTS openings.
- **Not drawn:** hatching (lawn, paving), furniture and the decorative elevation finishes (wood cladding, stone).
