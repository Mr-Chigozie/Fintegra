/**
 * PDF rendering of ReportTable (A4, repeated column headings, page numbers).
 * Several tables can go into one PDF (e.g. all payslips of a pay run), each
 * starting on a new page.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { cellText, type ReportMeta, type ReportTable, type Row } from "./table";

// Standard PDF fonts use WinAnsi encoding: map common symbols, drop the rest.
const MAP: Record<string, string> = { "₦": "NGN ", "✓": "OK", "✗": "X", "≥": ">=", "≤": "<=", "→": "->", "·": "-", "−": "-" };
const WIN_ANSI_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
export function pdfSafe(s: string): string {
  let out = "";
  for (const ch of s) {
    if (MAP[ch] !== undefined) out += MAP[ch];
    else {
      const c = ch.codePointAt(0)!;
      out += (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_ANSI_EXTRA.includes(ch) ? ch : "?";
    }
  }
  return out;
}

const M = 40; // margin
const FS = 8.5; // body size
const LH = 13; // line height
const GREY = rgb(0.39, 0.45, 0.55);
const DARK = rgb(0.06, 0.09, 0.16);

interface Fonts { regular: PDFFont; bold: PDFFont; italic: PDFFont }

function fit(font: PDFFont, text: string, size: number, width: number): string {
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (font.widthOfTextAtSize(text.slice(0, mid) + "…", size) <= width) lo = mid; else hi = mid - 1;
  }
  return text.slice(0, lo) + "…";
}

function columnWidths(t: ReportTable, f: Fonts, usable: number): number[] {
  const natural = t.columns.map((c, i) => {
    const sample = t.rows.slice(0, 300).map((r) => pdfSafe(cellText(r.cells[i] ?? null, c.kind)) + (i === 0 ? "    ".repeat(r.indent ?? 0) : ""));
    const w = Math.max(f.bold.widthOfTextAtSize(pdfSafe(c.label), FS), ...sample.map((s) => f.bold.widthOfTextAtSize(s, FS))) + 8;
    return c.kind === "text" ? Math.min(w, 260) : Math.min(Math.max(w, 52), 110);
  });
  const total = natural.reduce((a, b) => a + b, 0);
  if (total <= usable) {
    // Give spare room to the text columns
    const textIdx = t.columns.map((c, i) => (c.kind === "text" ? i : -1)).filter((i) => i >= 0);
    const spare = usable - total;
    if (textIdx.length) for (const i of textIdx) natural[i] += spare / textIdx.length;
    else natural[0] += spare;
    return natural;
  }
  // Shrink text columns first, then everything proportionally
  const numeric = natural.reduce((s, w, i) => s + (t.columns[i].kind === "text" ? 0 : w), 0);
  const textTotal = total - numeric;
  if (numeric < usable * 0.8 && textTotal > 0) {
    const scale = (usable - numeric) / textTotal;
    return natural.map((w, i) => (t.columns[i].kind === "text" ? w * scale : w));
  }
  return natural.map((w) => (w * usable) / total);
}

function drawTable(doc: PDFDocument, t: ReportTable, meta: ReportMeta, f: Fonts) {
  const landscape = t.landscape ?? t.columns.length > 6;
  const [W, H] = landscape ? [841.89, 595.28] : [595.28, 841.89];
  const usable = W - 2 * M;
  const widths = columnWidths(t, f, usable);
  let page!: PDFPage;
  let y = 0;

  const text = (s: string, x: number, yy: number, font: PDFFont, size = FS, color = DARK) =>
    page.drawText(pdfSafe(s), { x, y: yy, size, font, color });

  const header = (first: boolean) => {
    page = doc.addPage([W, H]);
    y = H - M;
    if (first) {
      if (meta.header) { text(meta.header, M, y, f.italic, 8, GREY); y -= 12; }
      text(meta.company, M, y, f.bold, 12); y -= 14;
      if (meta.registration) { text(meta.registration, M, y, f.regular, 8, GREY); y -= 12; }
      text(t.title, M, y - 4, f.bold, 14); y -= 22;
      for (const s of t.subtitle ?? []) { text(fit(f.regular, pdfSafe(s), 9, usable), M, y, f.regular, 9, GREY); y -= 12; }
      if (t.info?.length) {
        y -= 4;
        const half = usable / 2;
        t.info.forEach(([k, v], i) => {
          const col = i % 2, x = M + col * half;
          text(fit(f.bold, pdfSafe(k), FS, 110), x, y, f.bold);
          text(fit(f.regular, pdfSafe(v), FS, half - 120), x + 112, y, f.regular);
          if (col === 1 || i === t.info!.length - 1) y -= LH;
        });
      }
      y -= 8;
    } else {
      text(`${meta.company} · ${t.title} (continued)`, M, y, f.italic, 8, GREY);
      y -= 16;
    }
    // Column headings
    page.drawRectangle({ x: M, y: y - 4, width: usable, height: LH + 2, color: rgb(0.89, 0.91, 0.94) });
    let x = M;
    t.columns.forEach((c, i) => {
      const label = fit(f.bold, pdfSafe(c.label), FS, widths[i] - 6);
      const w = f.bold.widthOfTextAtSize(label, FS);
      text(label, c.kind === "text" ? x + 3 : x + widths[i] - 3 - w, y, f.bold);
      x += widths[i];
    });
    y -= LH + 4;
  };

  const drawRow = (r: Row) => {
    if (y < M + 30) header(false);
    if (r.style === "blank") { y -= LH / 2; return; }
    const bold = r.style === "heading" || r.style === "subtotal" || r.style === "total" || r.style === "grand";
    const font = r.style === "detail" ? f.regular : bold ? f.bold : f.regular;
    const size = r.style === "detail" ? FS - 0.5 : FS;
    const color = r.style === "detail" ? GREY : DARK;
    if (r.style === "total" || r.style === "grand" || r.style === "subtotal") {
      let x = M;
      t.columns.forEach((c, i) => { if (c.kind !== "text") page.drawLine({ start: { x: x + 4, y: y + LH - 3 }, end: { x: x + widths[i] - 2, y: y + LH - 3 }, thickness: 0.6, color: DARK }); x += widths[i]; });
    }
    let x = M;
    t.columns.forEach((c, i) => {
      const indent = i === 0 ? (r.indent ?? 0) * 10 : 0;
      const raw = pdfSafe(cellText(r.cells[i] ?? null, c.kind));
      const s = fit(font, raw, size, widths[i] - 6 - indent);
      const w = font.widthOfTextAtSize(s, size);
      page.drawText(s, { x: c.kind === "text" ? x + 3 + indent : x + widths[i] - 3 - w, y, size, font, color });
      x += widths[i];
    });
    if (r.style === "grand") {
      let gx = M;
      t.columns.forEach((c, i) => {
        if (c.kind !== "text") {
          page.drawLine({ start: { x: gx + 4, y: y - 3 }, end: { x: gx + widths[i] - 2, y: y - 3 }, thickness: 0.6, color: DARK });
          page.drawLine({ start: { x: gx + 4, y: y - 5 }, end: { x: gx + widths[i] - 2, y: y - 5 }, thickness: 0.6, color: DARK });
        }
        gx += widths[i];
      });
    }
    y -= r.style === "heading" ? LH + 2 : LH;
  };

  header(true);
  if (!t.rows.length) { text("No data for the selected filters.", M, y, f.italic, 9, GREY); y -= LH; }
  for (const r of t.rows) drawRow(r);
  if (t.notes?.length) {
    y -= 6;
    for (const n of t.notes) {
      if (y < M + 20) header(false);
      text(fit(f.italic, pdfSafe(n), 8, usable), M, y, f.italic, 8, GREY); y -= 11;
    }
  }
}

/** Render one or more tables into a single PDF. */
export async function toPdf(tables: ReportTable | ReportTable[], meta: ReportMeta): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(pdfSafe(Array.isArray(tables) ? tables[0]?.title ?? "Report" : tables.title));
  doc.setProducer("Fintegra");
  const f: Fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
  };
  const list = Array.isArray(tables) ? tables : [tables];
  for (const t of list) drawTable(doc, t, meta, f);
  // Footer with page numbers
  const pages = doc.getPages();
  const stamp = `Generated ${new Date().toLocaleString("en-GB", { timeZone: "Africa/Lagos" })}${meta.generatedBy ? ` by ${meta.generatedBy}` : ""}${meta.footer ? ` · ${meta.footer}` : ""}`;
  pages.forEach((p, i) => {
    const { width } = p.getSize();
    p.drawText(fit(f.regular, pdfSafe(stamp), 7, width - 2 * M - 70), { x: M, y: 20, size: 7, font: f.regular, color: GREY });
    const pn = `Page ${i + 1} of ${pages.length}`;
    p.drawText(pn, { x: width - M - f.regular.widthOfTextAtSize(pn, 7), y: 20, size: 7, font: f.regular, color: GREY });
  });
  return doc.save();
}
