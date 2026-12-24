import React, { useRef } from 'react';
import { Info, Sparkles, X } from 'lucide-react';
import { useStore } from '../store/useStore';
import { useShallow } from 'zustand/react/shallow';
import { DOCS_TABS, type DocsTabId } from '../docs/docsContent';
import { START_TOUR_EVENT } from '../utils/deepLink';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { AgentSetupPrompt } from './AgentSetupPrompt';

/**
 * Small (i) affordance that deep-links a panel to its explainer. Anywhere a
 * setting has a consequence on the machine, this is cheaper than a paragraph
 * of help text in the sidebar.
 */
export const DocsInfoButton: React.FC<{ tab: DocsTabId; className?: string; size?: string }> = ({
  tab,
  className = '',
  size = 'w-3.5 h-3.5',
}) => {
  const openDocs = useStore((s) => s.openDocs);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        openDocs(tab);
      }}
      title="Click for documentation"
      aria-label="Open documentation"
      className={`text-slate-400 hover:text-amber-500 transition-colors cursor-pointer shrink-0 ${className}`}
    >
      <Info className={size} />
    </button>
  );
};

const H = ({ children }: { children: React.ReactNode }) => (
  <h3 className="font-bold text-slate-800 dark:text-slate-100 text-lg">{children}</h3>
);

const P = ({ children }: { children: React.ReactNode }) => (
  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">{children}</p>
);

const Card = ({ children }: { children: React.ReactNode }) => (
  <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 rounded-xl p-4 flex flex-col gap-3">
    {children}
  </div>
);

const Step = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="text-xs [&:not(:first-child)]:border-t [&:not(:first-child)]:border-slate-200 dark:[&:not(:first-child)]:border-slate-700/60 [&:not(:first-child)]:pt-3">
    <strong className="text-slate-700 dark:text-slate-200">{title}</strong>
    <p className="text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">{children}</p>
  </div>
);

/** One row of the shortcut tables: the keys on the left, what they do on the right. */
const Key = ({ combo, children }: { combo: string; children: React.ReactNode }) => (
  <div className="text-xs flex gap-3 [&:not(:first-child)]:border-t [&:not(:first-child)]:border-slate-200 dark:[&:not(:first-child)]:border-slate-700/60 [&:not(:first-child)]:pt-2 [&:not(:last-child)]:pb-2">
    <kbd className="shrink-0 w-28 font-mono text-[11px] text-slate-700 dark:text-slate-200">
      {combo}
    </kbd>
    <span className="text-slate-500 dark:text-slate-400 leading-relaxed">{children}</span>
  </div>
);

const Warn = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/60 rounded-xl p-4 flex flex-col gap-2.5">
    <strong className="text-amber-800 dark:text-amber-300 font-semibold text-xs">{title}</strong>
    <p className="text-amber-700/90 dark:text-amber-400/90 text-xs leading-relaxed">{children}</p>
  </div>
);

/** One body per tab id — a missing entry is a compile error, not a blank panel. */
const DOCS_BODIES: Record<DocsTabId, React.ReactNode> = {
  selection: (
    <div className="flex flex-col gap-4">
      <H>🖱️ Selecting &amp; Moving</H>
      <P>
        With the <strong>Select</strong> tool, a shape is grabbed where it is actually drawn — its
        outline, or its fill if it has one. Shapes here are usually bare outlines, so the empty
        middle of a rectangle belongs to whatever is inside it, not to the rectangle. That is what
        lets you click a label sitting on a frame and get the label.
      </P>
      <Card>
        <Step title="Overlapping shapes: the smallest one wins">
          When several shapes are under the pointer, the click takes the one with the smallest
          footprint — the thing you almost always meant, and the same choice every time. Draw order
          only breaks ties between shapes of equal size.
        </Step>
        <Step title="Alt-click to reach what is underneath">
          <strong>Alt</strong>-click steps down through everything under the pointer, one shape per
          click, and wraps back to the top. Nothing is ever unreachable, however it is stacked.
        </Step>
        <Step title="Box-select">
          Drag across empty canvas to pull a rubber band; releasing selects everything it touches,
          enclosed or not. Hold <strong>Shift</strong> while dragging to add the band's catch to what
          is already selected.
        </Step>
        <Step title="Building a selection by hand">
          <strong>Shift</strong>-click adds a shape, and removes it again if it is already in.{' '}
          <strong>Ctrl/Cmd+A</strong> takes everything, and clicking empty canvas clears.
        </Step>
        <Step title="Moving">
          Dragging any selected shape moves the whole selection together. Once something is
          selected you can also grab it from anywhere inside its box, which is how you drag an
          outline-only shape without aiming at its stroke. With snapping on, the group lands on the
          grid as one, keeping the shapes' spacing exact.
        </Step>
        <Step title="Centring on the stock, or on another shape">
          <strong>H</strong> and <strong>V</strong> — and the two buttons beside X/Y Position in the
          inspector — centre the selection horizontally or vertically. One shape centres on the
          stock; with several selected, everything after the first moves onto the first-selected
          shape's centre, which is how you line a label up with the plate it sits on.
        </Step>
        <Step title="Resize and rotate">
          Drag anywhere on a shape to move it; the knobs are what resize it. There is one on each
          corner and it holds the corner opposite, so you can grow a shape leftwards without
          dragging it back afterwards. Hold <strong>Shift</strong> to keep the proportions. The stem
          above the box rotates about the shape's own centre — the crosshair in the middle of the
          box — and <strong>Shift</strong> there gives 15° steps. A line is grabbed by either end
          instead of by corners: its box has no thickness to take a corner, and Shift holds the
          angle it already has.
        </Step>
      </Card>
      <P>
        Locked shapes and shapes on hidden layers stay out of the way — they can neither be dragged
        nor caught by a box-select.
      </P>
    </div>
  ),

  shortcuts: (
    <div className="flex flex-col gap-4">
      <H>⌨️ Keyboard Shortcuts</H>
      <P>
        Shortcuts are ignored while the cursor is in a text box or a number field, so typing a
        dimension never triggers one.
      </P>
      <Card>
        <Key combo="H">
          Centre horizontally. With one shape selected its middle moves to the middle of the stock;
          with several, everything after the first jumps onto the <strong>first-selected</strong>{' '}
          shape's centre line, so pick the thing to line up against first.
        </Key>
        <Key combo="V">
          Centre vertically — the same rule, on the other axis. The two buttons beside{' '}
          <strong>X/Y Position</strong> in the inspector do exactly the same thing.
        </Key>
        <Key combo="← ↑ → ↓">
          Nudge the selection by one grid square — the same grid a drag snaps to, so a nudged shape
          lands on the same lines. With snapping off the step is 1 mm. Hold <strong>Shift</strong>{' '}
          for ten steps at a time, or <strong>Alt</strong> for a tenth of one. Holding a key down
          undoes as a single move, however far it travelled.
        </Key>
        <Key combo="Ctrl/Cmd + A">Select every shape in the design.</Key>
        <Key combo="Ctrl/Cmd + C">Copy the selection.</Key>
        <Key combo="Ctrl/Cmd + V">
          Paste, offset slightly from the original so the copy is not hidden underneath it.
        </Key>
        <Key combo="Delete / ⌫">
          Delete the selection — or, with the <strong>Node</strong> tool up, just the selected node
          of the path being edited.
        </Key>
        <Key combo="Ctrl/Cmd + Z">Undo.</Key>
        <Key combo="Ctrl/Cmd + Y">Redo.</Key>
        <Key combo="Ctrl/Cmd + S">
          Save the job — every sheet of it; add <strong>Shift</strong> for Save As.
        </Key>
        <Key combo="Esc">Put the current tool away and go back to Select.</Key>
      </Card>
      <P>
        Centring measures the shape as it is drawn on the material, rotation and scale included —
        not its X/Y origin — so a rotated shape lands where it looks centred. It is one undo step,
        however many shapes moved.
      </P>
      <H>With the mouse</H>
      <Card>
        <Key combo="Shift + click">Add a shape to the selection, or take it back out.</Key>
        <Key combo="Alt + click">
          Step down through overlapping shapes, one per click, to reach what is underneath.
        </Key>
        <Key combo="Shift + drag">
          On empty canvas, box-select and add the catch to the current selection. On the rotate
          stem, snap the angle to 15° steps.
        </Key>
      </Card>
      <H>Drawing a path</H>
      <Card>
        <Key combo="Enter">Finish the open path the Pen tool is drawing.</Key>
        <Key combo="Esc">Abandon it.</Key>
      </Card>
    </div>
  ),

  sheets: (
    <div className="flex flex-col gap-4">
      <H>🗂️ Sheets &amp; Layered Work</H>
      <P>
        The strip under the toolbar holds the sheets of one job. Etch still edits one design at a
        time — a sheet is one piece of stock, cut in one run — but a layered picture is six of them
        that share a size, a frame and a set of pin holes, and they now live side by side instead of
        as six saved files you load one after another.
      </P>
      <Card>
        <Step title="A new sheet inherits the board">
          <strong>+</strong> gives you a blank sheet carrying this one's stock size, material,
          machine and layers, because the next sheet of a job is cut from the same board. The
          copy button duplicates the sheet whole — which is how the next layer of a stack gets its
          frame and its registration holes already in the right place, with only the middle left to
          change. Double-click a tab to rename it; a new sheet follows the numbering of the one it
          came from, so "Sheet 3" makes "Sheet 4".
        </Step>
        <Step title="Each sheet keeps its own undo">
          Switching does not disturb anything: the drawing, the selection, the active layer and the
          whole undo stack travel with the sheet. What does <em>not</em> travel is the view — zoom
          and pan stay where they are, so flicking between two sheets of the same size lands them
          in exactly the same place on screen, which is how you see that sheet four's opening is
          inside sheet three's.
        </Step>
        <Step title="Copy and paste move work between sheets">
          The clipboard belongs to the job rather than to one sheet, so a frame drawn once can be
          pasted onto the rest. Registration Holes can do the whole job in one go — the dialog
          offers "add to all sheets", and each sheet works its holes out from its own stock so they
          land on the same millimetre. It warns if a sheet is a different size, because then they
          will not.
        </Step>
        <Step title="One save covers the whole job">
          Ctrl+S saves every sheet under one name, from whichever sheet you are on, and opening
          that name brings the whole strip back. Sheet names are left alone — the job is called one
          thing, its sheets are called what you called them. Exporting JSON writes the same job to
          a file. Until you save, sheets live in the browser session like the open design always
          has, and close only takes a sheet away — there is always at least one open.
        </Step>
      </Card>
    </div>
  ),

  workspace: (
    <div className="flex flex-col gap-4">
      <H>🖥️ Stock, Layers &amp; Units</H>
      <P>
        The canvas is the piece of material you are cutting, drawn 1:1 in millimetres. Set its size
        with the <strong>Stock</strong> boxes in the status bar, at the bottom left, and make it the
        real size of what is clamped down: it is the rectangle framing traces, the area the bed is
        probed over, and — through the work origin — what X0 Y0 is measured from. Designs start at
        300 × 200 mm; after that it is yours to set.
      </P>
      <P>
        Geometry outside the rectangle still draws, so you can see that it does not fit. Nothing
        stops it being cut, though — the app does not know your machine's travel, so a move past the
        edge of the stock is a cut into the spoilboard, a clamp, or thin air. Check it with Frame Job
        before you run anything.
      </P>
      <Card>
        <Step title="Layers carry the cut settings">
          Cut depth and the tool live on the layer, not the shape. Everything on the same layer is
          machined with the same settings, in one block of G-code, so group by operation —
          through-cuts on one layer, score lines on another.
        </Step>
        <Step title="Most of it is worked out for you">
          Pick the material in the status bar — and its thickness, on a router — and Etch derives the
          rest. On a router that is the feed rate, spindle speed and depth per pass, from the
          material and the cutter you chose. On a laser it is the speed, power and pass count, from
          the material and the tube: energy per millimetre of travel is what decides whether a line
          is marked, charred or untouched, so that is what the table holds and what the derivation
          keeps constant. You are asked for neither a chipload nor a power percentage, because nobody
          should have to guess one. On a laser, pick your machine from the list beside the target —
          60% of a 40 W CO2 tube and 60% of a 5 W diode are not the same job, and that choice is what
          makes a percentage mean something. The layer panel shows what it all settled on, and the
          Advanced disclosure underneath overrides any of it.
        </Step>
        <Step title="Operations">
          <strong>Cut</strong> follows the outline at full depth, <strong>Etch</strong> scores it at
          reduced power, and <strong>Fill</strong> hatches the interior. A shape can override its
          layer's treatment with the Machining control in the properties sidebar.
        </Step>
        <Step title="Origin and snapping">
          The canvas is drawn the way SVG is, with Y increasing <em>downward</em> from the top of the
          bed. A machine's work coordinates run the other way — Y increases away from you from the
          front-left corner. <strong>Work Origin</strong> in the Make panel is what converts between
          the two, and a wrong setting mirrors the whole job about the X axis. Symmetric shapes
          survive that unnoticed; engraved text comes out backwards, which is the symptom to watch
          for. Snap-to-grid quantizes new geometry to the grid pitch, which keeps joints and slots
          meeting exactly.
        </Step>
      </Card>
    </div>
  ),

  text: (
    <div className="flex flex-col gap-4">
      <H>🔤 Text &amp; Vectorizing</H>
      <P>
        A machine cannot cut a font. Text is stored as a string plus a font choice, and has to be
        converted to outlines before it appears in any toolpath — the app does this automatically a
        moment after you stop typing, and again whenever the font, size or weight changes.
      </P>
      <Card>
        <Step title="Why text can go missing from a job">
          If the font file could not be downloaded, the outlines do not exist and the text is left
          out of the toolpath. The Make panel says so and offers to convert; it does not silently
          ship a file with a hole in it.
        </Step>
        <Step title="Fonts come from the network">
          The picker lists Google Fonts and fetches the TTF on demand. Offline, you get the built-in
          font list only. Convert text to outlines while you still have a connection if you are
          taking a design to a machine that has none.
        </Step>
        <Step title="Thin strokes and small text">
          Below about 6 mm cap height most fonts have strokes narrower than a router bit, and the
          toolpath will not fit inside them. Engrave (fill) rather than cut at those sizes.
        </Step>
      </Card>
    </div>
  ),

  combine: (
    <div className="flex flex-col gap-4">
      <H>➕ Combining Shapes</H>
      <P>
        Select two or more shapes and the inspector offers <strong>Union</strong>,{' '}
        <strong>Subtract</strong>, <strong>Intersect</strong> and <strong>Exclude</strong>. They
        turn the selection into one path — which is how you draw a plate with a slot in it, or a
        bracket with a rounded corner bitten out, without leaving for another program and coming
        back through SVG import.
      </P>
      <Card>
        <Step title="The first shape you clicked is the one that matters">
          Order decides what happens, in the same way it does for the centre buttons: the{' '}
          <em>first-selected</em> shape is the base, and everything selected after it acts on that
          base. Subtract cuts the later shapes out of the first one — pick them the other way round
          and you keep the offcut and lose the part. The inspector names the base in each button's
          tooltip, so hover before clicking if you are unsure.
        </Step>
        <Step title="The inputs are used up">
          A combine consumes the shapes it combined, rather than hiding them underneath. That is
          deliberate: two shapes left stacked under their own union would have every shared edge
          cut twice. One undo brings them all back.
        </Step>
        <Step title="Only closed outlines can take part">
          A line or an unclosed pen path has no inside, so there is nothing to union or subtract.
          Those shapes are left exactly where they were and named in a note under the buttons,
          rather than being swallowed by an operation that could not use them.
        </Step>
        <Step title="Rotation and scale are baked in">
          The result is a plain path in the position you saw on screen, carrying no rotation or
          scale of its own — a union of a rotated rectangle and an unrotated circle has no single
          angle to inherit. Resize and rotate still work on it afterwards; it simply starts from
          square.
        </Step>
        <Step title="Holes survive">
          A shape that already has holes in it — a traced logo, imported artwork, vectorized text —
          keeps them. Unioning a ring to something else does not fill the ring.
        </Step>
      </Card>
      <P>
        If an operation would leave nothing at all — intersecting two shapes that do not overlap,
        or subtracting something that covers the base completely — nothing happens and the note
        says why. An empty path is indistinguishable from the tool having deleted your drawing.
      </P>
      <Card>
        <Step title="The eraser rubs out without deleting">
          Pick the eraser and drag over the drawing. The band it covers — the thickness is set in
          the inspector — drops out of the job: part of the length of a line, a corner of a hatched
          panel, a patch of a photo engraved as tone. Nothing under it is changed: the line is
          still one whole line, the photograph still has all its pixels.
        </Step>
        <Step title="It masks one layer — the active one">
          An eraser belongs to the layer it was drawn on and takes nothing off any other — erase
          across a cut line and a halftone fill running under it, and the dots stay, because they
          are still going to be machined. Pick the tool and the inspector asks which layer before
          you draw anything; a stroke can still be moved to another layer afterwards, like any
          other element. Snapping applies to the stroke like every
          other tool, so a mask lines up with a drawing built on the grid.
        </Step>
        <Step title="Undoing it is deleting it">
          Select the mask and delete it, and everything under it is machined again. That is the
          whole reason it is a shape rather than an edit — it survives saving, reopening and any
          amount of work in between, which an undo stack does not. Against an empty bed a mask is
          invisible by design, so picking up the eraser again outlines every one of them.
        </Step>
        <Step title="The plan says what it took">
          The toolpath notes report how many millimetres of path lie under the eraser, and whether
          anything was covered end to end. A path that has gone missing from the preview is
          accounted for there rather than left to be discovered on material.
        </Step>
      </Card>
    </div>
  ),

  fill: (
    <div className="flex flex-col gap-4">
      <H>🪡 Engrave Fill &amp; Hatch</H>
      <P>
        A filled shape is engraved by running parallel lines across its interior — a hatch. Outlines
        alone only score the edge, which on a solid glyph or logo reads as an outline drawing rather
        than a filled mark.
      </P>
      <Card>
        <Step title="Spacing is your beam or bit width">
          Set spacing to roughly the kerf: wider leaves visible stripes, narrower burns the same
          material twice and darkens or dishes it. 0.1–0.2 mm suits most diode lasers; for a router,
          use the cutter diameter.
        </Step>
        <Step title="Angle">
          45° hides the banding better than 0° or 90° on most material grain. Two passes at 45° and
          135° give a solid fill at the cost of doubling the time.
        </Step>
        <Step title="Outline with fill">
          Keeping the outline gives a crisp edge around the hatched area. Turn it off when the fill
          is meant to blend into surrounding engraving.
        </Step>
      </Card>
      <Card>
        <Step title="The paint bucket">
          Pick the fill tool and click inside any region the drawing encloses — one petal of a
          mandala, one panel of a sign, the space between two letters — and that region becomes a
          filled shape on the fill layer (or the etch layer, if there is none), without drawing its
          outline again. Anything enclosed inside it stays a hole. The new shape's own outline is
          not machined: the lines that bound it are already in the drawing.
        </Step>
        <Step title="Gaps">
          Two strokes meant to meet rarely quite do. A gap narrower than about a third of a
          millimetre is sealed and the fill stays in; the tool tells you when it had to. A wider
          gap is treated as a doorway you drew, the fill goes through it, and if it reaches the edge
          of the stock the tool says so — undo, close the line, and click again.
        </Step>
      </Card>
    </div>
  ),

  import: (
    <div className="flex flex-col gap-4">
      <H>📥 SVG Import</H>
      <P>
        Imported SVGs are converted to real geometry, not embedded — every path is flattened to
        polylines the exporter can machine, and stroke colours become layers so an existing
        cut/score colour convention survives the trip.
      </P>
      <Card>
        <Step title="Units are assumed, then reported">
          An SVG that declares no physical size is read at its user-unit scale and fitted to the
          bed. The import report tells you the resulting size in millimetres — check it before
          cutting, because a drawing that came out at 1/25 scale looks perfectly reasonable on
          screen.
        </Step>
        <Step title="Artwork can also arrive by link">
          A sibling app can hand a design straight over: Volt sends a PCB paste stencil as a
          link that opens here with the artwork already loaded. It travels in the URL fragment, so
          it never reaches a server or a log, and it is cleared from the address bar as it is read
          — a reload will not import it twice. Artwork that arrives this way is never scaled to the
          bed, because its size is the whole point of it; if it is bigger than the stock it is
          placed at true size and reported, rather than quietly shrunk to fit.
        </Step>
        <Step title="Sharing a job as a link">
          The share button copies a link with the whole job inside it — every sheet, not just the
          one on screen — which is why there is no account, no expiry and nothing to take down.
          Nothing is uploaded; the design travels in the part of the URL that never reaches a
          server. The cost is length: a job with a shaded photograph in it can want tens of
          kilobytes of link, and a chat app that shortens a link that long throws the design
          away with it. Etch says how long the link is, and refuses outright rather than hand you
          one too long for a browser to open — export the JSON and send the file instead.
        </Step>
        <Step title="What is skipped">
          Embedded images, filters, gradients and text nodes have no toolpath equivalent and are
          reported as skipped rather than dropped in silence. Convert text to paths in your drawing
          program first, or retype it here.
        </Step>
      </Card>
    </div>
  ),

  stencils: (
    <div className="flex flex-col gap-4">
      <H>🩹 Solder Paste Stencils</H>
      <P>
        A thin sheet with an aperture over every SMD pad: lay it on the board, squeegee paste
        through it, lift it off, place the parts, reflow. Physbox Volt generates them from a milled
        PCB and sends them here as a single layer — which is what lets the offsetter tell an
        aperture from the outline, and what cuts the apertures before the outline frees the sheet.
      </P>
      <Card>
        <Step title="Measure your kerf once">
          Cuts are offset by half the kerf in the status bar, which defaults to 0.1mm. On a stencil
          that figure is the difference between a joint and a bridge. Cut a square of a known size,
          measure it, halve the difference.
        </Step>
        <Step title="Never scale it">
          Handed-over artwork is placed at true size and never fitted to the bed. Resize it and it
          lines up with nothing, while looking perfectly correct on screen.
        </Step>
        <Step title="Stock">
          Thin, flat and opaque, 0.1–0.15mm; 5 mil is the commercial gauge. It has to absorb your
          wavelength: a CO2 or UV laser takes almost any polymer, a blue diode needs dark stock —
          black polyester, or the single-layer shim Volt exports — and a fibre laser should cut
          0.1mm stainless instead. Unsure about a film? Lay it on black card and fire one low-power
          line; if the card marks and the film does not, the beam went through it.
        </Step>
      </Card>
      <div className="rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 p-4">
        <strong className="text-xs text-amber-900 dark:text-amber-200">Material note: Vinyl and PVC</strong>
        <p className="text-xs text-amber-800 dark:text-amber-300/90 mt-1 leading-relaxed">
          Do not laser cut vinyl or PVC film; use polyester, Mylar, or stencil film with ducted extraction.
        </p>
      </div>
    </div>
  ),

  images: (
    <div className="flex flex-col gap-4">
      <H>🖼️ Photos &amp; Dithering</H>
      <P>
        The image dialog turns a photograph or a logo into something machinable in one of four
        ways. Three of them decide, at import, that each pixel is either cut or not; the fourth
        keeps the greys and lets darkness reach the machine as something that varies along the
        move.
      </P>
      <Card>
        <Step title="Trace, halftone, scanline">
          <strong>Trace</strong> follows the outline between dark and light and gives you real
          vector paths — the right choice for a logo or a silhouette.{' '}
          <strong>Halftone</strong> and <strong>scanline</strong> approximate tone with dots or
          lines of varying size at a spacing you choose. All three are governed by the threshold
          slider: it is the line between "dark" and "light", and if the preview comes out empty it
          is nearly always the setting to move first.
        </Step>
        <Step title="Photo Tone (or Carved Relief)">
          The fourth mode does not trace anything. The pixels go into the design as an image, and
          the exporter sweeps across them line by line, varying laser power — or, on a router,
          cutter depth — with how dark the picture is at each point. Because the greys are kept
          rather than baked into a toolpath, the size, sweep pitch, angle and depth all stay
          editable afterwards.
        </Step>
        <Step title="Cut out the subject">
          For a photograph of someone against a plain white or black backdrop. Tick{' '}
          <strong>Cut out the subject</strong> and the backdrop is read off the picture's edges
          and ignored, the edge of whatever is left becomes one closed outline on the cut layer,
          and the mode you picked is applied to the subject only — so Photo Tone engraves the
          person and not the wall behind them, and the finished piece is their silhouette. The
          backdrop is found by flooding in from the edges rather than by colour alone, which is
          what keeps a white shirt on a white wall inside the outline instead of cutting a hole
          through it. Hairs and dust are tidied off the cut line, since a spike one pixel wide is
          a whisker of material that breaks off in the hand; the radius, the backdrop colour and
          the tolerance are under Advanced when the picture's edges read wrong. An{' '}
          <strong>Any colour</strong> backdrop is there too, for a photograph against a coloured
          wall: it matches the edge colour in colour rather than in grey, and is less certain than
          white or black, since anything the wall's colour goes with it.
        </Step>
      </Card>
      <Card>
        <Step title="Brightness, contrast and gamma">
          Brightness and contrast are straight-line adjustments, which is their limitation: pulling
          back a sky that is coming out scorched also flattens the shadows that were already right.{' '}
          <strong>Gamma</strong> bends the middle greys without moving black or white — above 1
          lightens them, which is the usual fix for a photograph engraving too dark, and below 1
          deepens them. Most of what a laser visibly does to wood happens in a narrow part of the
          power range, and gamma is the control that maps a photograph onto it.
        </Step>
        <Step title="Dithering — for machines that cannot hold a low power">
          A diode laser at 8% and at 12% often marks the same, so a photograph's shadow detail
          collapses into one flat grey however carefully it was adjusted. Dithering sidesteps the
          problem entirely: the picture becomes pure black-and-white dots fired at a single power,
          and tone comes from how many dots land — the way a newspaper prints a photograph.
          Floyd–Steinberg is the sharpest and the noisiest, Stucki the smoothest, Jarvis between
          them; Ordered 8×8 gives a visible regular pattern that some materials take better than
          scattered dots. It applies to Photo Tone only.
        </Step>
        <Step title="Match the line pitch to the dots">
          A dithered picture <em>is</em> its dots, so sweeping at a coarser pitch than the dots are
          wide samples them almost at random — the result is noisy rather than merely coarse. The
          dialog notices when the pitch is too coarse and offers the matching figure as a button.
          Take it, and remember that a fine pitch is proportionally more sweeps and proportionally
          more time.
        </Step>
      </Card>
      <Warn title="⚠️ A photo on the wrong layer does nothing">
        An image on a cut or etch layer is skipped by the planner with a note. &ldquo;Cut this photo
        out&rdquo; and &ldquo;engrave it as tone&rdquo; are different jobs, and only one of them is
        ever meant — so the dialog will only aim a Photo Tone import at a Shade layer, making one
        if the design has none.
      </Warn>
    </div>
  ),

  toolpaths: (
    <div className="flex flex-col gap-4">
      <H>🛠️ Toolpaths &amp; G-Code</H>
      <P>
        The exporter turns visible layers into GRBL-dialect G-code. It has two modes because the two
        machines differ in what the Z axis means: a laser stays at one height and modulates power,
        while a router plunges.
      </P>
      <Card>
        <Step title="Laser mode (M3 / M5)">
          Power rides on the motion lines as an S value scaled from the layer's power percentage.
          There is no Z motion at all, so bed levelling does not apply — focus is set by hand.
        </Step>
        <Step title="CNC mode">
          Depth is reached in as many passes as the cutter can stand — a 1/8" end mill takes about
          2.5 mm at a time in ply, so 18 mm is eight passes whatever the layer says. The tool never
          drops straight into the work: it ramps in at a shallow angle along the path, or helixes
          down if the contour is closed, because a bit that snaps almost always snaps on entry.
          Depth is measured from work Z0, which is why Z zeroing has to be right before anything
          else matters.
        </Step>
        <Step title="Cutter offset and tabs">
          A through-cut runs half a cutter <em>outside</em> the line, and its holes half a cutter
          inside, so the part comes out the size you drew it rather than a tool-width smaller.
          Closed cuts also get holding tabs — short bridges of material left at the bottom of the
          cut so the part is not loose under a spinning bit on the last pass. Snap or pare them off
          afterwards. Both are per-layer settings if you want them off.
        </Step>
        <Step title="A laser cannot have tabs — it has bridges">
          A tab is material left at the <em>bottom</em> of a cut, and a beam goes through or it does
          not, so a laser holds a part the only other way there is: short stretches of the outline
          left unburnt. Off by default, since a part dropping onto the honeycomb is what most jobs
          want; the checkbox is on the cut layer, next to the derived speed and power. The width
          follows the stock — about a millimetre in 3 mm ply, wider in thicker stock, never more
          than a knife goes through in one stroke — and they are spaced like the tabs, at least
          three to a part so it is held rather than hinged.
        </Step>
        <Step title="Stacking sheets: registration holes">
          Generators → Registration Holes drops pin holes on the stock — three in an L, which
          cannot be rotated or flipped onto itself, so a sheet only goes on the pins the way it was
          cut. They are placed from the stock rather than from the drawing, so running it on every
          sheet of a layered piece with the same size and settings puts them on the same
          millimetre. They land on their own layer, cut inside the line so the pins fit rather than
          rattle, and the dialog says if they would fall on your artwork.
        </Step>
        <Step title="What will still be attached when it finishes">
          Every plan works out what the sheet comes apart into and says so: how many pieces come
          away, and — the one worth stopping for — whether any of them carries engraving. Engraving
          runs before the cut that releases it, so a picture in a frame is finished and then the
          piece it is on drops. The check reads the real toolpath, so tabs, bridges, an eraser
          stroke drawn across a cut, and the stock trim all count as holding exactly as they will
          on the machine.
        </Step>
        <Step title="A laser is offset too, by half its kerf">
          A beam is not a line either: it takes material off both sides of where it was pointed, so
          a part cut down its own outline finishes one kerf small and every hole one kerf large.
          The same correction applies, at a tenth of the size — the kerf figure is in the status
          bar beside the laser, it defaults to 0.1 mm, and it is stored against the machine that is
          connected, so two lasers on one account keep their own. Measure yours once: cut a square
          of a known size, and half the difference is the number. Set it to 0 to drive the beam
          down the line, and note that scored and engraved layers stay on the line regardless — a
          scored line is meant to be where it was drawn.
        </Step>
        <Step title="Pockets are cleared in rings, not scanned">
          On a router an engraved area is cleared with rings that follow its
          walls, innermost first, so the last pass is the one against the wall and
          the cutter never goes from a stepover to a full-width slot and back
          twice per line — which is the chatter, the marked walls and the short
          cutter life a zig-zag gives. A laser still scans: it has no side load,
          and the scan is the engraving.
        </Step>
        <Step title="A through-cut is roughed, then finished">
          A cutter in a deep cut deflects away from the wall under load and
          springs back where the load eases, so one pass leaves a wall that is
          neither straight nor square. Etch roughs a fraction of a millimetre wide
          of the line and comes back with one light lap at it. That lap carries
          the holding tabs, because it is the pass that frees the part, and it
          curves onto the wall along an arc in waste material rather than driving
          straight at it — feeding straight at the line leaves a dwell mark you
          can see on a finished edge and measure on a fitted one. None of it is
          asked for: it applies where the depth makes it worth having, and is
          skipped where it is not. The switches are in the Make panel's advanced
          options.
        </Step>
        <Step title="Holes the size of the cutter are drilled">
          A hole cannot be milled round with a cutter the same size as itself, so
          one within a tenth of the cutter's diameter is plunged instead, pecking
          in stages so the chips clear. It comes out at the cutter's diameter, and
          the plan says so. A small circle that is <em>not</em> inside anything is
          a disc to be cut out, and the cutter goes round the outside of it as it
          always did.
        </Step>
        <Step title="What runs first">
          Order is by operation, not by where a layer sits in the list: shading and fills, then
          etching, then cuts. A through-cut releases the part from the stock, so anything engraved after it is
          engraved on a piece free to shift. Within one operation the layer order stands, and
          interior holes are cut before the outline containing them for the same reason.
        </Step>
        <Step title="Engraving a photograph">
          A Shade layer machines an imported image as tone rather than as a shape: the picture is
          swept line by line, and how dark it is at each point decides how hard the beam fires — or,
          on a router, how deep the cutter goes. The layer's power and depth are what black comes
          out at, and every lighter grey is a proportion of it, so the way to lighten a whole
          engraving is to turn the layer down rather than to edit the picture. Import one with the
          Photo Tone (or Carved Relief) mode in the image dialog; the pixels stay in the document,
          so size, sweep pitch and depth are all still adjustable afterwards. On a router, a relief
          wants a ball nose — a flat cutter leaves each sweep as a terrace.
        </Step>
        <Step title="Shapes that touch, cut once">
          Two shapes drawn edge to edge share a line, and the planner would otherwise drive it
          twice: on a laser the doubled line comes out darker and burns through thin ply where the
          rest of the outline does not, and on a router the second pass sends the cutter full depth
          down a slot that is already air. Shared edges are cut once by default, and the plan notes
          how much doubled line it removed. Fills, shading, tabbed cuts and lines shared between
          two different layers are left alone — there the repetition is either the job itself or a
          choice the planner is in no position to make. There is a switch in the Make panel's
          advanced options if a doubled line was genuinely intended.
        </Step>
        <Step title="Reading the preview">
          The Make panel draws the real toolpath: cutting moves in their layer colours, rapids as
          faint dashed lines, and an estimate of cutting distance and time. Long dashed lines
          criss-crossing the job mean the tool is spending its time travelling — usually a sign of
          geometry split across layers that could share one.
        </Step>
      </Card>
      <Card>
        <Step title="One tool per layer">
          Each layer carries a tool number. Layers that share one are machined together; where the
          number changes the program stops, switches everything off, retracts, and waits for you to
          swap the tool and press Resume. A job whose layers all use one tool never stops.
        </Step>
        <Step title="Which tool for what">
          Flat end mills cut and clear pockets — the wider the bit, the faster and the coarser, and
          nothing survives detail finer than the bit is wide. V-bits engrave: line width comes from
          depth, so they hold the sharp corners a round cutter rounds off. Ball noses give smooth
          engraved floors but a ragged edge on a through-cut. The layer inspector describes each one
          and warns about the pairings it knows are wrong — a 6 mm cutter on an etch layer, or a
          1.5 mm cutter asked to go 12 mm deep. None of this applies to a laser: it has one head,
          whatever came with it, and no tool to choose.
        </Step>
        <Step title="How multi-tool jobs are ordered">
          Still fills, then etching, then cuts — tool changes are cheap and a part cut loose early is
          not, so nothing is ever hoisted across an operation to save a swap. Within fills and
          etching the tool already in the spindle goes first, so two V-bit layers either side of an
          end-milled one cost one change rather than two. Within cutting, holes keep their place
          ahead of the outline that contains them even when the two use different tools.
        </Step>
        <Step title="Re-zero Z after every change">
          A new tool is a new length, so work Z0 moves with it. On a multi-tool job the program also
          pauses before the first cut, so you can confirm what is actually in the collet — the
          spindle does not start until you resume.
        </Step>
      </Card>
      <Card>
        <Step title="Running it">
          With a machine connected, <strong>Run on Machine</strong> in the G-code panel streams the
          program over USB, one line at a time, paced by the controller's own acknowledgements. The
          status bar keeps the progress, pause and stop controls visible with every panel closed —
          shutting a dialog does not stop a cutter.
        </Step>
        <Step title="Pauses that are meant to happen">
          A tool change (<code>M6</code>) or a programmed stop (<code>M0</code>) parks the tool,
          switches the spindle or laser off, retracts 5 mm and waits. A banner says what it is
          waiting for, with a shortcut straight to the machine controls — touch off Z on the new
          tool there and hit <strong>Resume Job</strong> in the same panel. The work origin panel
          will tell you if you have not re-zeroed since the job stopped.
        </Step>
        <Step title="Trimming feed and power while it runs">
          The <strong>Live Trim</strong> controls beside the progress bar nudge feed rate, laser
          power (or spindle speed) and rapid speed on the machine as it cuts, in 1% and 10% steps
          with a button to go back to what the program asked for. This is what to reach for when a
          cut is scorching or running slightly too fast — the alternative is stopping the job and
          starting again on material that has already been cut into and can no longer be lined up.
          The percentages shown are read back from the controller, not from what was clicked, so
          they stay right if the machine is reset or trimmed from a pendant. They are steps rather
          than a slider because that is exactly what the controller understands. Feed and power go
          back to 100% when the job reaches the next layer: a correction made for the cut is not a
          correction for the etch pass that follows it. Rapid speed is not a layer setting and
          holds for the whole job.
        </Step>
        <Step title="When something goes wrong">
          If the controller refuses a line, the job stops rather than streaming the rest of the
          program into a machine that has lost the plot. Stop and E-STOP both reset the controller
          and kill spindle and laser output.
        </Step>
      </Card>
      <Warn title="⚠️ Preview is geometry, not a simulation">
        The preview shows the path the tool will follow. It does not model the kerf, the bit
        diameter, clamps, or whether the material is where you think it is. Frame the job on the
        machine before committing to it.
      </Warn>
    </div>
  ),

  testgrid: (
    <div className="flex flex-col gap-4">
      <H>🧪 Material Test Grid</H>
      <P>
        A grid of squares, each cut at different settings, on a scrap of the material you are about
        to use for real. Open the design browser (click the design name, or Ctrl+O) and pick it under <strong>Generators</strong>. It is
        the first thing to run on an unfamiliar sheet, and the honest answer to every question that
        starts &ldquo;what power should I use for…&rdquo;.
      </P>
      <P>
        Etch derives feeds and power from the material, the thickness and the machine, and that is
        usually right. What it cannot know is this particular tube after two hundred hours, how
        blunt this cutter has got, or what an unlabelled sheet off a market stall actually is. The
        grid answers all three by measurement instead of estimate.
      </P>
      <Card>
        <Step title="What the axes are">
          On a laser, speed across and power down. On a router, feed rate across and spindle RPM
          down. You give the two ends of each range and how many steps; the grid fills in evenly and
          labels every row and column.
        </Step>
        <Step title="Filled or outline">
          <strong>Filled</strong> squares are engraved solid, so the grid reads as a row of shades
          (or depths) and you pick the one you wanted. <strong>Outline</strong> squares test whether
          a setting cuts through — for that one, lift the material clear of the bed first, or every
          square that does cut through cuts into whatever is underneath.
        </Step>
        <Step title="Each square really is cut at its label">
          Every cell gets its own layer holding an explicit speed and power, overriding the derived
          figures — including parts of the range the feeds model would have refused, which is the
          whole point of a sweep. The labels are engraved on a separate layer at settings certain to
          mark, because a label cut at the cell's own settings would be unreadable in exactly the
          cells worth reading.
        </Step>
        <Step title="It replaces what is on the canvas">
          The grid is a job of its own, not an addition to yours — save the open design first if
          you want it back. It keeps that design's stock size, material and thickness, since a
          test cut for the wrong material tests nothing you can use.
        </Step>
        <Step title="Check it fits">
          The dialog shows the size the grid needs against the stock you have, and warns before
          generating if it will not fit. Anything hanging over the edge is trimmed out of the
          toolpath, so those cells would come back blank.
        </Step>
      </Card>
      <P>
        Read the result with a ruler and good light, then set the layer speed and power on the real
        job to match the cell you liked. Keep the offcut — a labelled test grid taped to the sheet
        it came from is worth more than any table of numbers.
      </P>
    </div>
  ),

  zeroing: (
    <div className="flex flex-col gap-4">
      <H>🎯 Machine Setup &amp; Zeroing</H>
      <P>
        Before any laser or CNC job you have to tell the machine where the work actually is. The
        machine panel does this under <strong>Set Work Origin</strong>, which appears once a machine
        is connected over USB. The origin is the corner of your stock that the G-code treats as X0
        Y0 Z0 — get it wrong and the job cuts in the wrong place, or into the bed.
      </P>
      <Card>
        <Step title="1️⃣ Home first ($H)">
          Homing establishes machine coordinates against the limit switches. Everything below sets a
          <em> work</em> offset (G54) on top of that, so homing after zeroing keeps the origin — a
          soft reset does too.
        </Step>
        <Step title="2️⃣ Jog X/Y to the origin">
          Use the arrow pad to drive the tool over the point on your stock that should be X0 Y0.
          Steps are 0.1 / 1 / 10 mm — take the last approach at 0.1 mm and sight down the tool. The
          red ⏹ button cancels a jog in flight. Then press <strong>Set XY Zero</strong>, and{' '}
          <strong>Go To Zero</strong> to confirm it landed where you meant.
        </Step>
        <Step title="2️⃣ On a laser, sight with the guide spot">
          There is nothing to sight down on a laser — the head is a box, and the red pointer diode
          some machines carry is mounted off to one side of the actual beam, so zeroing to the
          pointer puts every job out by that offset, the same amount in the same direction every
          time. Press <strong>Guide Spot</strong> to fire the real beam at pointer power, put scrap
          under the head, and jog the <em>dot</em> onto the corner of your stock before zeroing.
          Raise the percentage beside the button until the dot is visible — it is a percentage of
          your controller's own full scale (<code>$30</code>), and the S word it works out to is
          shown next to it. Etch turns laser mode (<code>$32</code>) off while the spot is lit and
          back on the moment it goes out, because GRBL only energises the beam during a feed move
          and a pointer is a head standing still. If your dot still only appears while the head is
          moving — some controllers gate the laser on motion below anything <code>$32</code> reaches
          — tick <strong>Jiggle to stay lit</strong>, which traces a 0.1 mm cross around the spot to
          keep it firing. The cross returns to its own centre, so the point you are sighting does
          not creep. The spot switches itself off after two minutes, and whenever a job starts. Wear
          your glasses: it is a low power, not a safe one.
        </Step>
        <Step title="3️⃣ Zero Z — with a touch plate or by hand">
          There are two equally good ways, side by side in the panel. Use whichever you have the
          kit for: a plate needs a clip and a surface that conducts; paper works on anything.
        </Step>
        <Step title="With a touch plate">
          Clip the probe lead to the tool and sit the plate on the stock's top face. Then{' '}
          <strong>prove the circuit</strong>: touch the plate to the tool by hand and watch the
          probe light under the button turn green. Etch refuses to probe until it has seen the
          circuit close once on this connection, and refuses while it reads closed with nothing
          touching — a probe only stops when that circuit closes, and with the clip off or the tip
          glazed the first stab would drive the tool 10 mm into the stock. Park the tool a few mm
          above the plate, enter your plate's real thickness, and press{' '}
          <strong>Probe Z Zero</strong>. The tool descends slowly until the circuit closes, then
          work Z0 is set at the stock surface. <strong>Remove the plate before cutting.</strong>
        </Step>
        <Step title="By hand, with paper">
          Lay a sheet of paper on the stock and jog
          Z down in 0.1 mm steps until the paper just drags under the tool. Press{' '}
          <strong>Set Z Zero Here</strong> and the shim thickness (0.1 mm for copier paper) is added
          back, so Z0 lands on the stock rather than on the paper. It is as accurate as your feel for
          the drag — good to a few hundredths in practice, and it works on wood, acrylic and painted
          stock where a plate has nothing to conduct to.
        </Step>
        <Step title="4️⃣ Frame, then cut">
          Framing traces the job's bounding box so you can check it fits the stock — at low laser
          power on a laser, and retracted with the spindle off on a router, which is sitting on the
          surface it was just zeroed against. For routing, Probe Bed then measures a grid across the
          job so cut depth follows a board that is not flat.
        </Step>
      </Card>
      <Warn title="⚠️ If the probe misses">
        A probe that runs its full travel without touching — plate not under the tool, tool parked
        more than 10 mm above it — <strong>does not set Z zero</strong>, and says so in red. That
        is deliberate: zeroing on a missed probe would tell the machine the stock surface is
        wherever the tool ran to, and the next cut would plunge that far past it. Fix the setup
        and run it again rather than starting the job. The search is short on purpose, and the
        circuit has to be proved by hand first, so a clip left off is caught before the tool
        moves rather than 25 mm into the board.
      </Warn>
      <P>
        Requires a Chromium browser (WebSerial) and GRBL-compatible firmware — GRBL 1.1, FluidNC, or
        grblHAL. The plate thickness field defaults to 13 mm and is remembered between sessions;
        measure your own plate and set it once, before the first cut. Work Z0 lands exactly that far
        below the plate's top face, so a value left at someone else's plate is a cut too deep by the
        difference — the one number here that is wrong silently.
      </P>
    </div>
  ),

  levelling: (
    <div className="flex flex-col gap-4">
      <H>📐 Bed Levelling</H>
      <P>
        No bed is flat and no board is straight. A 0.2 mm dish across 300 mm is enough to cut
        through a veneer at one end of a job and not scratch it at the other. Probing a grid across
        the job measures that surface, and the exported CNC toolpath is warped to follow it.
      </P>
      <Card>
        <Step title="Automatic mode — unattended, needs a conductive job">
          The machine drives itself to every point and probes it (a <code>G38.2</code> move down
          onto the surface), lifting to a 5 mm clearance between points. Nothing is asked of you
          while it runs. Because the tool moves and you do not, the probe circuit has to be live
          everywhere on the job: clip on the tool, other lead on the workpiece. Bare metal or a
          copper-clad PCB is the case this is for. It refuses to start until the circuit has been
          proved by hand on this connection — the same light as the touch-plate zero.
        </Step>
        <Step title="Assisted mode — any material">
          The machine parks over each point and waits. Slide a touch plate under the tool and{' '}
          <strong>Probe here</strong>, or jog Z down until the tool just kisses the surface and{' '}
          <strong>Use current Z</strong> — the jog pad stays live while a point is pending, and the
          captured position is taken once motion has settled. Wood, acrylic, painted stock: nothing
          has to conduct. <strong>Skip</strong> records a point flat, <strong>Stop</strong> ends the
          grid.
        </Step>
        <Step title="Plate thickness does not enter into the heightmap">
          Heights here are differences, so a plate of constant thickness under every point cancels
          out — as does the tool sitting on the surface in the hand-wound method. What matters is
          that you use the <em>same</em> method at every point of one grid. The thickness box beside{' '}
          <strong>Probe Z Zero</strong> is a different thing entirely: it is the depth of work Z0
          below whatever you touched off on.
        </Step>
        <Step title="Milling a PCB: set the plate thickness to 0">
          Touching Z off directly on the copper with a plate thickness still set (it defaults to 13
          mm and is remembered per machine, not per document) tells the controller the surface is 13
          mm higher than it is, and the first plunge goes through the board into the spoilboard. Zero
          on bare copper means thickness <code>0</code>. Touch off somewhere on the board itself,
          too — the map is anchored to the datum point, so a datum on a fixture beside the job is a
          datum the grid cannot resolve against.
        </Step>
        <Step title="How many points">
          The two boxes are the point counts across X and along Y. They default to the job's aspect
          ratio so the spacing is about the same on both axes — a 400 × 100 mm board suggests 9 × 3,
          not 3 × 3 — and either can be set by hand between 2 and 10. <em>auto</em> returns to the
          suggestion. Every point costs a probing cycle, so 3 × 3 catches tilt, and 5 × 5 or more is
          for a dish or a twist.
        </Step>
        <Step title="Zero Z first">
          The map is a correction, so it has to read zero where the depth is already right — the
          point you touched off Z at. That is what it is anchored to, which means Z has to be zeroed
          before the bed is probed. Probe it first and the map is anchored to an arbitrary corner of
          the grid instead, and the whole job is cut deep or shallow by the height difference
          between the two. The panel says so in amber when that has happened; re-probe after
          zeroing.
        </Step>
        <Step title="How the correction is applied">
          Long cutting moves are subdivided and each point's Z is raised or lowered by the
          interpolated height beneath it, so the depth of cut follows the surface across the move
          rather than stepping at its end. Outside the probed area the correction holds at the edge
          value rather than extrapolating a slope that was never measured.
        </Step>
        <Step title="Laser jobs are not levelled">
          A laser toolpath has no Z, so there is nothing to warp. The heightmap is only applied to
          CNC-mode output.
        </Step>
        <Step title="With no machine connected">
          Probing without hardware returns a simulated tilt and dish so you can see what levelling
          does to the output. It is labelled as simulated everywhere it appears — never send a job
          levelled against a simulated map to a real machine.
        </Step>
      </Card>
      <Warn title="⚠️ Points that never make contact">
        If the probe misses at some points they are recorded flat and the count is reported. The
        levelling will be wrong there — a flat reading in the middle of a tilted map is a step in
        the toolpath. Re-probe rather than cutting through it.
      </Warn>
    </div>
  ),

  mcp: (
    <div className="flex flex-col gap-4">
      <H>🤖 AI &amp; Agents (MCP)</H>
      <P>
        The Sparkles panel drives the same generators the toolbar does — radial symmetry, mandala
        rings, borders — from a written instruction, and works entirely in the browser.
      </P>
      <P>
        Your own coding agent can drive Etch too: read the design, import artwork, add elements and
        generate G-code. Paste this to Claude Code, Codex, Cursor, Antigravity or any other agent
        that can run commands on this computer:
      </P>
      <AgentSetupPrompt />
      <Card>
        <Step title="Then">
          Start a new agent session with Etch open in this browser, and ask &ldquo;Which PhysBox apps
          are connected?&rdquo; This page connects by itself.
        </Step>
        <Step title="How it connects">
          The agent runs a small server on this computer, and this page talks to it on{' '}
          <code>localhost:3142</code>. It needs no account.
        </Step>
      </Card>
    </div>
  ),

  license: (
    <div className="flex flex-col gap-4">
      <H>⚖️ License &amp; Terms</H>
      <P>
        PhysBox: Etch is distributed under the <strong>PhysBox Permissive Public License (PPPL-1.0)</strong>.
        Commercial use of generated G-code, toolpaths, and engraved goods is fully permitted with attribution.
      </P>
      <div className="bg-slate-100 dark:bg-slate-950 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed max-h-[50vh] overflow-y-auto">
{`PhysBox Permissive Public License (PPPL-1.0)
Copyright (c) 2026 PhysBox Contributors and Authors. All Rights Reserved.

1. PERMISSION AND SCOPE
Permission is granted to access, execute, and use the Software for personal, educational, research, and commercial purposes, including the generation, export, and commercial utilization of output artifacts (such as toolpaths, G-code, and laser/engraver instructions).

2. PERMITTED COMMERCIAL USE OF OUTPUTS
You are fully permitted to design, manufacture, sell, and monetize any physical workpieces, laser-cut materials, or etched parts produced using the Software.

3. ATTRIBUTION & RESTRICTIONS ON SOFTWARE FORKING
(a) Attribution: The copyright notice and license must be retained in all copies or substantial portions of the Software.
(b) No Standalone Forking or Hosted Service Redistribution: You may NOT redistribute, sublicense, re-brand, or host the Software source as a competing standalone service or software fork without explicit prior written authorization.
(c) Brand Protection: The names "PhysBox", "Etch", "Volt", "Mesh", "Flux", or the names of their contributors may not be used to endorse or promote third-party products without specific prior written permission.

4. STRICT DISCLAIMER OF LIABILITY & PHYSICAL MACHINERY WARNING
THE SOFTWARE, LASER/CNC TOOLPATH CALCULATORS, AND MACHINE CONTROLLERS ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND. IN NO EVENT SHALL THE AUTHORS BE LIABLE FOR ANY CNC/LASER DAMAGE, TOOL BREAKAGE, FIRE, FUMES, WORKPIECE LOSS, BUSINESS INTERRUPTION, OR BODILY INJURY RESULTING FROM OPERATION OF MACHINERY. OPERATORS ASSUME SOLE RESPONSIBILITY FOR LASER SAFETY, EYE PROTECTION, CLAMPING, AND MACHINE LIMITS.`}
      </div>
    </div>
  ),
};

/** The app's Reference Guide. Grouped tabs on the left, one explainer on the right. */
export const DocsModal: React.FC = () => {
  const { isDocsOpen, docsTab, setDocsTab, closeDocs } = useStore(
    useShallow((s) => ({
      isDocsOpen: s.isDocsOpen,
      docsTab: s.docsTab,
      setDocsTab: s.setDocsTab,
      closeDocs: s.closeDocs,
    })),
  );
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y(dialogRef, isDocsOpen, closeDocs);
  if (!isDocsOpen) return null;

  return (
    // Above the export and machine modals (z-50), which would otherwise paint
    // over the docs they just opened.
    <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm z-[60] flex items-center justify-center p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="docs-modal-title" className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-100 dark:border-slate-800 shadow-2xl max-w-3xl w-full max-h-[85vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-900/80">
          <div className="flex items-center gap-2">
            <Info className="w-5 h-5 text-amber-500" />
            <h2 id="docs-modal-title" className="font-bold text-slate-800 dark:text-slate-100 text-base">
              Physbox Etch Reference Guide
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                closeDocs();
                window.dispatchEvent(new CustomEvent(START_TOUR_EVENT));
              }}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-xs font-semibold transition-colors cursor-pointer"
              title="Replay the 5-step interactive workspace tour"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Quick Tour</span>
            </button>
            <button
              onClick={closeDocs}
              aria-label="Close"
              title="Close"
              className="p-1 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row flex-1 overflow-hidden min-h-0">
          <div className="w-full sm:w-52 bg-slate-50 dark:bg-slate-900/60 border-b sm:border-b-0 sm:border-r border-slate-200 dark:border-slate-800 p-2.5 sm:p-3 flex flex-row sm:flex-col gap-1.5 sm:gap-1 shrink-0 overflow-x-auto sm:overflow-y-auto">
            {DOCS_TABS.map(({ group, items }) => (
              <div key={group} className="flex flex-row sm:flex-col gap-1 sm:mb-1.5 shrink-0">
                <span className="hidden sm:block px-1 pt-1.5 text-[9px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  {group}
                </span>
                {items.map(({ id, label }) => (
                  <button
                    key={id}
                    onClick={() => setDocsTab(id)}
                    className={`px-3 py-1.5 text-left rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap sm:whitespace-normal shrink-0 ${
                      docsTab === id
                        ? 'bg-amber-500 text-white shadow'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ))}
          </div>

          <div className="flex-1 p-4 sm:p-6 overflow-y-auto min-w-0">{DOCS_BODIES[docsTab]}</div>
        </div>
      </div>
    </div>
  );
};
