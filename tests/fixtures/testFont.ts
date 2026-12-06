import * as opentype from 'opentype.js';
import { registerLocalFont } from '../../src/utils/textVectorizer';

interface OTPathBuilder {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  curveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void;
  quadTo(x1: number, y1: number, x: number, y: number): void;
  close(): void;
}

interface OTGlyphConstructor {
  new (options: {
    name: string;
    unicode?: number;
    advanceWidth: number;
    path: OTPathBuilder;
  }): unknown;
}

interface OTFontConstructor {
  new (options: {
    familyName: string;
    styleName: string;
    unitsPerEm: number;
    ascender: number;
    descender: number;
    glyphs: unknown[];
  }): { toArrayBuffer(): ArrayBuffer };
}

interface OpentypeConstructors {
  Path: new () => OTPathBuilder;
  Glyph: OTGlyphConstructor;
  Font: OTFontConstructor;
}

function getOpentype(): OpentypeConstructors {
  const mod = opentype as unknown as { default?: OpentypeConstructors } & OpentypeConstructors;
  return mod.default ?? mod;
}

/**
 * Builds a minimal, self-contained OpenType font buffer for offline tests.
 *
 * Every printable ASCII glyph gets a valid closed contour with curved cubic
 * Beziers (and an inner counter on rounded letters) so text-on-path warping
 * and G-code arc fitting exercise real curves without hitting cdn.jsdelivr.net.
 */
export function buildTestFontBuffer(familyName = 'TestFont'): ArrayBuffer {
  const { Path, Glyph, Font } = getOpentype();

  const notdef = new Glyph({
    name: '.notdef',
    unicode: 0,
    advanceWidth: 600,
    path: new Path(),
  });

  const space = new Glyph({
    name: 'space',
    unicode: 32,
    advanceWidth: 320,
    path: new Path(),
  });

  const glyphs: unknown[] = [notdef, space];
  const rounded = new Set(['O', 'o', 'C', 'c', 'S', 's', 'a', 'e', 'u', 'G', 'Q', '0', '8']);

  for (let code = 33; code <= 126; code++) {
    const ch = String.fromCharCode(code);
    const p = new Path();
    if (rounded.has(ch)) {
      // Curved oval contour (exercises Bezier warping & arc fitting).
      p.moveTo(300, 0);
      p.curveTo(480, 0, 540, 160, 540, 350);
      p.curveTo(540, 540, 480, 700, 300, 700);
      p.curveTo(120, 700, 60, 540, 60, 350);
      p.curveTo(60, 160, 120, 0, 300, 0);
      p.close();
      // Inner counter for closed-loop letters.
      if (ch === 'O' || ch === 'o' || ch === '0') {
        p.moveTo(300, 140);
        p.curveTo(200, 140, 170, 230, 170, 350);
        p.curveTo(170, 470, 200, 560, 300, 560);
        p.curveTo(400, 560, 430, 470, 430, 350);
        p.curveTo(430, 230, 400, 140, 300, 140);
        p.close();
      }
    } else {
      // Arched stem contour combining lines and a quadratic top arch.
      p.moveTo(80, 0);
      p.lineTo(80, 620);
      p.quadTo(300, 740, 520, 620);
      p.lineTo(520, 0);
      p.close();
    }

    glyphs.push(
      new Glyph({
        name: `uni${code.toString(16).toUpperCase().padStart(4, '0')}`,
        unicode: code,
        advanceWidth: 600,
        path: p,
      })
    );
  }

  const font = new Font({
    familyName,
    styleName: 'Regular',
    unitsPerEm: 1000,
    ascender: 800,
    descender: -200,
    glyphs,
  });

  return font.toArrayBuffer();
}

/** Registers the synthetic offline font for `familyName` in `textVectorizer`. */
export async function registerTestFont(familyName: string): Promise<void> {
  await registerLocalFont(familyName, buildTestFontBuffer(familyName));
}
