/**
 * Generates the application icon as a PNG with no image-library dependency.
 *
 * The icon is a filled rounded square with a lighter inner ring, drawn at 256px
 * and downsampled to the sizes Electron needs. Run with `npm run icon` after
 * changing the shape or colours.
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUTPUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'resources');
const SIZES = [16, 32, 256];

const BACKGROUND = [15, 42, 51, 255];
const RING = [94, 200, 190, 255];
const CENTRE = [216, 245, 242, 255];

const crcTable = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = -1;
  for (const byte of buffer) {
    c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

function encodePng(size, pixels) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < size; x += 1) {
      const target = rowStart + 1 + x * 4;
      const source = (y * size + x) * 4;
      raw[target] = pixels[source];
      raw[target + 1] = pixels[source + 1];
      raw[target + 2] = pixels[source + 2];
      raw[target + 3] = pixels[source + 3];
    }
  }
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function drawIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const centre = (size - 1) / 2;
  const outerRadius = size * 0.46;
  const ringOuter = size * 0.34;
  const ringInner = size * 0.24;
  const pupilRadius = size * 0.12;
  const cornerRadius = size * 0.22;

  const put = (x, y, colour) => {
    const index = (y * size + x) * 4;
    pixels[index] = colour[0];
    pixels[index + 1] = colour[1];
    pixels[index + 2] = colour[2];
    pixels[index + 3] = colour[3];
  };

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      // Rounded-square background.
      const dxEdge = Math.max(cornerRadius - x, x - (size - 1 - cornerRadius), 0);
      const dyEdge = Math.max(cornerRadius - y, y - (size - 1 - cornerRadius), 0);
      if (Math.hypot(dxEdge, dyEdge) > cornerRadius) {
        put(x, y, [0, 0, 0, 0]);
        continue;
      }

      const distance = Math.hypot(x - centre, y - centre);
      if (distance <= pupilRadius) {
        put(x, y, CENTRE);
      } else if (distance >= ringInner && distance <= ringOuter) {
        put(x, y, RING);
      } else if (distance <= outerRadius + size) {
        put(x, y, BACKGROUND);
      }
    }
  }
  return pixels;
}

mkdirSync(OUTPUT_DIR, { recursive: true });
for (const size of SIZES) {
  const file = join(OUTPUT_DIR, `icon-${size}.png`);
  writeFileSync(file, encodePng(size, drawIcon(size)));
  console.log(`wrote ${file}`);
}
