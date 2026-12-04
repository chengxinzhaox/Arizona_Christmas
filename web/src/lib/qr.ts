import qrcode from 'qrcode-generator';

/** Returns the QR modules for a URL as one SVG path, plus the grid size it is drawn on. */
export function qrPath(text: string): { path: string; size: number } {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  let path = '';
  for (let row = 0; row < count; row += 1) {
    let run = 0;
    for (let column = 0; column <= count; column += 1) {
      const dark = column < count && qr.isDark(row, column);
      if (dark) {
        run += 1;
      } else if (run) {
        // Merge each horizontal run of dark modules into a single rectangle.
        path += `M${column - run} ${row}h${run}v1h${-run}z`;
        run = 0;
      }
    }
  }
  return { path, size: count };
}
