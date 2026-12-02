// Re-tones the midnight-garden engraving into the celestial hero's palette,
// so the wall and the hero read as two plates from one book: the garden's
// warm brown-black ground becomes the hero's midnight indigo, its olive
// leaves cool to the slate blue of the hero's clouds, and the peonies lean
// a little toward the shop's burgundy. Gold and ivory are left alone.
// Works on raw RGB pixels; used by brand-images.mjs.

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return [h, s, l];
}

function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r, g, b] =
    hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x]
    : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  const m = l - c / 2;
  return [r + m, g + m, b + m];
}

// Tunables, named for what they do to the picture.
export const GARDEN_TONE = {
  leafHue: 204,        // slate blue of the hero's clouds
  leafSaturation: 0.6,
  flowerHueShift: -12, // crimson toward burgundy
  flowerSaturation: 0.78,
  flowerDim: 0.93,     // a little quieter, so the indigo and gold lead
  groundHue: 212,      // the hero's night sky
  groundSaturation: 0.52,
  groundLift: 0.04,   // so the ground reads as indigo, not black
};

export function toneGarden(data, channels, t = GARDEN_TONE) {
  for (let i = 0; i < data.length; i += channels) {
    let [h, s, l] = rgbToHsl(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255);

    // Leaves and moss (yellow-green through green): cool to slate blue.
    // Gold (below about 45 degrees) is outside the window and stays gold.
    const leaf = smooth(44, 58, h) * (1 - smooth(170, 200, h));
    if (leaf > 0) {
      h = h + (t.leafHue - h) * leaf;
      s = s * (1 - leaf * (1 - t.leafSaturation));
    }
    // Peonies and foxgloves (magenta through red).
    const flower = h >= 300 ? smooth(300, 330, h) : 1 - smooth(8, 24, h);
    if (flower > 0 && leaf === 0) {
      h = h + t.flowerHueShift * flower;
      s = s * (1 - flower * (1 - t.flowerSaturation));
      l = l * (1 - flower * (1 - t.flowerDim));
    }

    let [r, g, b] = hslToRgb(h, s, l);

    // The ground: the darker the pixel, the more it takes the indigo.
    const dark = 1 - smooth(0.07, 0.34, l);
    if (dark > 0) {
      const [nr, ng, nb] = hslToRgb(t.groundHue, t.groundSaturation, l + t.groundLift * dark);
      r += (nr - r) * dark;
      g += (ng - g) * dark;
      b += (nb - b) * dark;
    }
    data[i] = Math.round(Math.min(1, Math.max(0, r)) * 255);
    data[i + 1] = Math.round(Math.min(1, Math.max(0, g)) * 255);
    data[i + 2] = Math.round(Math.min(1, Math.max(0, b)) * 255);
  }
  return data;
}
