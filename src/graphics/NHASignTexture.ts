import * as THREE from 'three';

/**
 * Generates a crisp retro-reflective Pakistani NHA (National Highway Authority)
 * expressway overhead gantry canvas texture for NHA_Sign_Face.
 */
export function createNHASignTexture(maxAnisotropy = 8): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1400;
  canvas.height = 420;
  const ctx = canvas.getContext('2d')!;

  // Retro-reflective NHA emerald highway green background with subtle vertical metallic sheen
  const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
  grad.addColorStop(0, '#075830');
  grad.addColorStop(0.5, '#054927');
  grad.addColorStop(1, '#043a1f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle retro-reflective micro-grid pattern
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
  ctx.lineWidth = 1;
  for (let x = 0; x < canvas.width; x += 14) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, canvas.height);
    ctx.stroke();
  }

  // Outer white reflective highway border
  const pad = 16;
  ctx.strokeStyle = '#f3f6f4';
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.roundRect(pad, pad, canvas.width - pad * 2, canvas.height - pad * 2, 22);
  ctx.stroke();

  // E-75 Highway Route Shield Badge (top-left)
  const bx = 56;
  const by = 52;
  const bw = 210;
  const bh = 112;
  ctx.fillStyle = '#e8a917';
  ctx.beginPath();
  ctx.roundRect(bx, by, bw, bh, 16);
  ctx.fill();
  ctx.strokeStyle = '#111615';
  ctx.lineWidth = 5;
  ctx.stroke();

  ctx.fillStyle = '#0e1412';
  ctx.font = '700 22px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('NHA EXPRESSWAY', bx + bw / 2, by + 33);
  ctx.font = '800 54px "JetBrains Mono", monospace';
  ctx.fillText('E-75', bx + bw / 2, by + 91);

  // Main headline: E-75 MURREE EXPRESSWAY
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.font = '700 58px Inter, system-ui, sans-serif';
  ctx.fillText('E-75 MURREE EXPRESSWAY', 300, 108);

  // Destination line: GHORA GALI + distance + upward highway arrow
  ctx.fillStyle = '#dceee3';
  ctx.font = '700 50px Inter, system-ui, sans-serif';
  ctx.fillText('GHORA GALI', 302, 178);

  ctx.fillStyle = '#f7c242';
  ctx.font = '700 46px "JetBrains Mono", monospace';
  ctx.fillText('6.5 KM   ↑', 720, 178);

  // Divider line
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(46, 224);
  ctx.lineTo(canvas.width - 46, 224);
  ctx.stroke();

  // Bottom warning amber band: STEEP GRADIENT - USE LOW GEAR
  ctx.fillStyle = '#e5a315';
  ctx.beginPath();
  ctx.roundRect(48, 252, canvas.width - 96, 118, 14);
  ctx.fill();

  ctx.fillStyle = '#101414';
  ctx.textAlign = 'center';
  ctx.font = '800 46px Inter, system-ui, sans-serif';
  ctx.fillText('▲  STEEP GRADIENT — USE LOW GEAR  ▲', canvas.width / 2, 327);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}
