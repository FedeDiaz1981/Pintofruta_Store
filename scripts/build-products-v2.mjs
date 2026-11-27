import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const base = process.argv[2] ?? 'E:/FD/WBI/maxi/Proyectos/en curso/Pintofruta/Descargas/uploads/products';
const destination = path.join(base, 'v2');
const entries = await fs.readdir(base, { withFileTypes: true });
const files = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
const originals = new Map();
const originalsById = new Map();

for (const name of files) {
  if (!/^\d+-/.test(name)) continue;
  const stem = path.basename(name, path.extname(name));
  const list = originals.get(stem) ?? [];
  list.push(name);
  originals.set(stem, list);
  const id = name.match(/^(\d+)-/)?.[1];
  if (id) {
    const idList = originalsById.get(id) ?? [];
    idList.push(name);
    originalsById.set(id, idList);
  }
}

await fs.mkdir(destination, { recursive: true });

let replacements = 0;
let fallbacks = 0;
const unmatched = [];
const conflicts = [];
const errors = [];

for (const generated of files.filter((name) => /^v2_\d+-/.test(name))) {
  const stem = path.basename(generated, path.extname(generated)).slice(3);
  const generatedId = stem.match(/^(\d+)-/)?.[1];
  const matches = originals.get(stem) ?? (generatedId ? originalsById.get(generatedId) ?? [] : []);
  if (matches.length === 0) {
    unmatched.push(generated);
    continue;
  }
  if (matches.length > 1) {
    conflicts.push({ generated, matches });
    continue;
  }

  const original = matches[0];
  const source = path.join(base, generated);
  const target = path.join(destination, original);
  const extension = path.extname(original).toLowerCase();

  try {
    let pipeline = sharp(source);
    if (extension === '.jpg' || extension === '.jpeg') {
      // JPEG no admite alpha; se conserva el producto sobre fondo blanco.
      pipeline = pipeline.flatten({ background: '#ffffff' }).jpeg({ quality: 95 });
    } else if (extension === '.webp') {
      pipeline = pipeline.webp({ lossless: true });
    } else {
      pipeline = pipeline.png({ compressionLevel: 6 });
    }
    await pipeline.toFile(target);
    replacements++;
  } catch (error) {
    errors.push(`${generated}: ${error.message}`);
  }
}

for (const names of originals.values()) {
  for (const original of names) {
    const target = path.join(destination, original);
    try {
      await fs.access(target);
    } catch {
      try {
        await fs.copyFile(path.join(base, original), target);
        fallbacks++;
      } catch (error) {
        errors.push(`${original}: ${error.message}`);
      }
    }
  }
}

console.log(JSON.stringify({ destination, replacements, fallbacks, unmatched, conflicts, errors }, null, 2));
