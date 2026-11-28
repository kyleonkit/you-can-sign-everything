// Run inside the renderer by main.js when GSIGN_SELFTEST is set.
(async () => {
  const fields = state.fields.map((f) => ({ id: f.id, kind: f.kind, guess: f.guess, label: f.label, rect: f.rect.map((n) => Math.round(n)) }));
  // fill every field with its suggested tool, using a generated signature image
  const c = document.createElement('canvas');
  c.width = 300; c.height = 90;
  const x = c.getContext('2d');
  x.font = '700 60px "Dancing Script"';
  x.fillStyle = '#0b1f66';
  x.fillText('Test', 10, 65);
  const png = c.toDataURL('image/png');
  for (const f of state.fields) {
    if (f.guess === 'signature' || f.guess === 'initial') await placeImage(f, f.guess, png);
    else if (f.guess === 'check') placeCheck(f);
    else if (f.guess === 'date') placeText(f, '11/28/2026');
    else placeText(f, 'Sample ' + f.id);
  }
  document.activeElement && document.activeElement.blur();
  // open the menu on the first field for the screenshot
  const first = document.querySelector('.field');
  if (first) { const b = first.getBoundingClientRect(); openMenu(state.fields[0], b.left + 10, b.bottom); }
  await new Promise((r) => setTimeout(r, 300));
  const captured = await buildSignedPdf();
  let bytes = null;
  if (captured) {
    let s = '';
    for (let i = 0; i < captured.length; i += 0x8000) s += String.fromCharCode.apply(null, captured.subarray(i, i + 0x8000));
    bytes = btoa(s);
  }
  return { count: fields.length, fields, placed: state.placed.length, pdf: bytes };
})();
