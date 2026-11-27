// Tiny PDF writer for tests: places Helvetica text at given positions (or draws
// shapes only, to imitate a scan). Produces a valid xref so pdf.js reads it cleanly.
//   makePdf(lines)                -> one page
//   makePdf([lines, lines], { pages: true }) -> several pages
import { deflateSync } from 'node:zlib';

// image: { width, height, gray: Uint8Array } -> drawn over the whole first page, like a scan.
export function makePdf(content = [], { drawOnly = false, pages = false, padBytes = 0, image = null } = {}) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const pageLines = pages ? content : [content];
  const streams = pageLines.map((lines) =>
    drawOnly
      ? '0.2 g 40 300 520 400 re f 1 g 60 320 480 360 re f'
      : lines.map(([x, y, text, size = 10]) => `BT /F1 ${size} Tf ${x} ${y} Td (${esc(text)}) Tj ET`).join('\n'),
  );
  // 1 catalog, 2 pages, 3 font, then (page, content) pairs
  const n = streams.length;
  const pageIds = streams.map((_, i) => 4 + i * 2);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${n} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  const imageId = image ? 4 + n * 2 : null;
  streams.forEach((ops, i) => {
    const withImage = image && i === 0;
    const pageOps = withImage ? `q 595 0 0 842 0 0 cm /Im1 Do Q\n${ops}` : ops;
    const xobj = withImage ? ` /XObject << /Im1 ${imageId} 0 R >>` : '';
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${pageIds[i] + 1} 0 R /Resources << /Font << /F1 3 0 R >>${xobj} >> >>`);
    objects.push(`<< /Length ${Buffer.byteLength(pageOps, 'latin1')} >>\nstream\n${pageOps}\nendstream`);
  });
  if (image) {
    const data = deflateSync(Buffer.from(image.gray));
    objects.push(`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>\nstream\n${data.toString('latin1')}\nendstream`);
  }
  // Optional unreferenced binary stream, imitating the image data of a scanned page.
  if (padBytes > 0) {
    let pad = '';
    for (let i = 0; i < padBytes; i++) pad += String.fromCharCode(33 + ((i * 7919) % 90));
    objects.push(`<< /Length ${padBytes} >>\nstream\n${pad}\nendstream`);
  }
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
