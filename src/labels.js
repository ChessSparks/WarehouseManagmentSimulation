import * as THREE from 'three';

function hash(str) {
  let h = 2166136261;
  for (const c of str) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function toTexture(canvas, renderer) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer ? renderer.capabilities.getMaxAnisotropy() : 4;
  return t;
}

/** Shelf location label: yellow arrow block, location code, barcode. */
export function slotLabelTexture(text, arrow, renderer) {
  const c = document.createElement('canvas');
  c.width = 448;
  c.height = 120;
  const g = c.getContext('2d');
  g.fillStyle = '#fbfbf5';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#ffc400';
  g.fillRect(0, 0, 92, c.height);

  g.fillStyle = '#111';
  g.beginPath();
  if (arrow === 'up') {
    g.moveTo(46, 20); g.lineTo(82, 80); g.lineTo(10, 80);
  } else {
    g.moveTo(10, 36); g.lineTo(82, 36); g.lineTo(46, 96);
  }
  g.closePath();
  g.fill();

  g.font = 'bold 60px Consolas, "Courier New", monospace';
  g.textBaseline = 'middle';
  g.fillText(text, 104, 64);

  // pseudo barcode derived from the label text
  let h = hash(text);
  let x = 318;
  while (x < 436) {
    const w = 2 + (h & 3);
    if (h & 4) g.fillRect(x, 16, w, 88);
    x += w + 1;
    h = (h >>> 3) | ((h & 7) << 29);
  }

  g.lineWidth = 6;
  g.strokeStyle = '#111';
  g.strokeRect(3, 3, c.width - 6, c.height - 6);
  return toTexture(c, renderer);
}

/** Hanging aisle / door sign. */
export function signTexture(big, small, renderer, { bg = '#14408a', fg = '#ffffff', accent = '#ffc400' } = {}) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = bg;
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = accent;
  g.fillRect(0, c.height - 26, c.width, 26);
  g.fillStyle = fg;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let size = 120; // shrink long words to fit
  do g.font = `bold ${size}px "Segoe UI", Arial, sans-serif`;
  while (g.measureText(big).width > c.width - 40 && (size -= 6) > 30);
  g.fillText(big, c.width / 2, 100);
  g.font = '600 34px "Segoe UI", Arial, sans-serif';
  g.fillText(small, c.width / 2, 190);
  g.lineWidth = 8;
  g.strokeStyle = fg;
  g.strokeRect(4, 4, c.width - 8, c.height - 8);
  return toTexture(c, renderer);
}

/** Text painted on the floor (transparent background). */
export function floorTextTexture(text, renderer, color = '#ffd21f') {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = color;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = 'bold 84px "Segoe UI", Arial, sans-serif';
  g.fillText(text, c.width / 2, c.height / 2 + 4);
  return toTexture(c, renderer);
}

/** Polished concrete floor. */
export function concreteTexture(renderer) {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#9a9b9d';
  g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 9000; i++) {
    const v = 130 + Math.random() * 50;
    g.fillStyle = `rgba(${v},${v},${v + 2},${Math.random() * 0.25})`;
    g.fillRect(Math.random() * 512, Math.random() * 512, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }
  g.strokeStyle = 'rgba(60,60,60,0.35)';
  g.lineWidth = 2;
  g.strokeRect(0, 0, 512, 512); // expansion joints
  const t = toTexture(c, renderer);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
