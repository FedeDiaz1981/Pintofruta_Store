import { readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

import { Pool } from "pg";
import { chromium } from "playwright";

const DEFAULT_BASE_URL = "http://localhost:3000";
const DEFAULT_IMAGE_DIR = "E:\\FD\\WBI\\maxi\\Proyectos\\en curso\\Pintofruta\\Traspaso\\products\\products";
const STOP_WORDS = new Set([
  "a", "al", "con", "de", "del", "el", "en", "la", "las", "los", "y", "o", "por", "para", "sin",
  "un", "una", "cc", "gr", "kg", "ml", "u", "caja", "pack", "producto", "productos", "image", "productos",
]);

function loadEnv(file) {
  const result = {};
  try {
    const text = readFileSync(file, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^\s*([^#=]+?)\s*=\s*(.*)\s*$/);
      if (match) result[match[1].trim()] = match[2].trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
    }
  } catch {}
  return result;
}

function parseArgs(argv) {
  const args = { baseUrl: process.env.BASE_URL || DEFAULT_BASE_URL, imageDir: DEFAULT_IMAGE_DIR, limit: 10, productId: "", help: false };
  for (const raw of argv) {
    if (raw === "--help" || raw === "-h") { args.help = true; continue; }
    const [key, ...rest] = raw.replace(/^--/, "").split("=");
    const value = rest.join("=");
    if (key === "base-url" && value) args.baseUrl = value;
    if (key === "image-dir" && value) args.imageDir = value;
    if (key === "limit" && value) args.limit = Math.max(1, Number(value) || 10);
    if (key === "product-id" && value) args.productId = value;
  }
  return args;
}

function printHelp() {
  console.log(`Uso:
  npm run robot:local-product-images -- --limit=10

Opciones:
  --base-url=URL       Sitio local o remoto. Por defecto: ${DEFAULT_BASE_URL}
  --image-dir=RUTA     Carpeta de imágenes a revisar.
  --limit=N             Cantidad máxima de productos sin imagen.
  --product-id=ID       Procesar un producto específico si está sin imagen.
  --help                Mostrar esta ayuda.

El navegador se abre visible y el acceso se realiza manualmente. Cada producto muestra hasta 10 candidatos y requiere confirmación.`);
}

function normalize(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(value) {
  return [...new Set(normalize(value).split(" ").filter((token) => token.length >= 3 && !STOP_WORDS.has(token)))];
}

function toLongPath(filePath) {
  if (process.platform !== "win32" || filePath.startsWith("\\\\?\\")) return filePath;
  return `\\\\?\\${path.resolve(filePath)}`;
}

function mimeFor(fileName) {
  const ext = path.extname(fileName).toLowerCase();
  return { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif" }[ext] || "application/octet-stream";
}

function scoreCandidate(product, fileName) {
  const productText = normalize([product.brand, product.name, product.detail, product.presentation, product.sku].join(" "));
  const fileText = normalize(fileName);
  const productTokens = tokens(productText);
  let score = 0;
  if (new RegExp(`(?:^|-)${product.id}(?:-|\\.)`).test(fileName)) score += 100;
  if (product.brand && fileText.includes(normalize(product.brand))) score += 15;
  for (const token of productTokens) {
    if (fileText.includes(token)) score += token.length >= 7 ? 4 : 2;
  }
  return score;
}

async function listCandidates(dir, product) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && /\.(jpe?g|png|webp|gif)$/i.test(entry.name));
  return files
    .map((entry) => ({ name: entry.name, path: path.join(dir, entry.name), score: scoreCandidate(product, entry.name) }))
    .filter((candidate) => candidate.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, 10);
}

async function candidatesForOverlay(candidates) {
  return Promise.all(candidates.map(async (candidate) => {
    const buffer = await readFile(toLongPath(candidate.path));
    return { name: candidate.name, score: candidate.score, dataUrl: `data:${mimeFor(candidate.name)};base64,${buffer.toString("base64")}` };
  }));
}

async function fetchProducts(pool, args) {
  const params = [];
  let where = "where deleted_at is null and coalesce(btrim(image), '') = ''";
  if (args.productId) {
    params.push(Number(args.productId));
    where += ` and id = $${params.length}`;
  }
  const result = await pool.query(`
    select id, brand, name, detail, presentation, sku
    from products
    ${where}
    order by id
    limit ${Math.floor(args.limit)}
  `, params);
  return result.rows;
}

function waitForSelection(page, product, candidates, registerResolver) {
  return new Promise(async (resolve) => {
    registerResolver((value) => resolve(value));
    await page.evaluate(({ product, candidates }) => {
      document.getElementById("pf-local-image-picker")?.remove();
      const overlay = document.createElement("div");
      overlay.id = "pf-local-image-picker";
      Object.assign(overlay.style, { position: "fixed", inset: "0", zIndex: "2147483647", background: "rgba(27,18,10,.68)", display: "flex", alignItems: "center", justifyContent: "center", padding: "24px", fontFamily: "Arial,sans-serif" });
      const panel = document.createElement("div");
      Object.assign(panel.style, { background: "#fbf8f1", color: "#4d2d1b", borderRadius: "22px", maxWidth: "1100px", width: "100%", maxHeight: "90vh", overflow: "auto", padding: "24px", boxShadow: "0 24px 80px rgba(0,0,0,.4)" });
      const title = document.createElement("h2"); title.textContent = "Elegí una imagen"; title.style.margin = "0 0 8px"; title.style.fontSize = "26px"; panel.append(title);
      const subtitle = document.createElement("p"); subtitle.textContent = `Producto #${product.id}: ${product.name}`; subtitle.style.margin = "0 0 18px"; subtitle.style.fontWeight = "700"; panel.append(subtitle);
      const grid = document.createElement("div"); Object.assign(grid.style, { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: "14px" });
      for (const [index, candidate] of candidates.entries()) {
        const button = document.createElement("button"); button.type = "button"; button.dataset.index = String(index); Object.assign(button.style, { border: "1px solid #ddcbb8", background: "white", borderRadius: "14px", padding: "10px", cursor: "pointer", textAlign: "left" });
        const image = document.createElement("img"); image.src = candidate.dataUrl; image.alt = candidate.name; Object.assign(image.style, { width: "100%", height: "150px", objectFit: "contain", background: "#f5ecdf", borderRadius: "10px" }); button.append(image);
        const label = document.createElement("div"); label.textContent = `${index + 1}. ${candidate.name}`; Object.assign(label.style, { marginTop: "8px", fontSize: "11px", lineHeight: "1.3", overflowWrap: "anywhere" }); button.append(label);
        button.addEventListener("click", () => window.pfSelectCandidate(index)); grid.append(button);
      }
      panel.append(grid);
      const actions = document.createElement("div"); Object.assign(actions.style, { display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "20px" });
      const skip = document.createElement("button"); skip.type = "button"; skip.textContent = "Omitir"; Object.assign(skip.style, { border: "1px solid #ddcbb8", background: "white", borderRadius: "999px", padding: "10px 18px", cursor: "pointer", fontWeight: "700" }); skip.addEventListener("click", () => window.pfSkipCandidate()); actions.append(skip); panel.append(actions);
      overlay.append(panel); document.body.append(overlay);
    }, { product, candidates });
  });
}

async function waitForAdmin(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 120000 }).catch(() => undefined);
  await page.getByRole("button", { name: "Productos", exact: true }).waitFor({ state: "visible", timeout: 120000 });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  const env = { ...loadEnv(".env"), ...loadEnv(".env.local") };
  const pool = new Pool({ connectionString: env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  const browser = await chromium.launch({ headless: false });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const rl = readline.createInterface({ input, output });

  try {
    const products = await fetchProducts(pool, args);
    console.log(`Productos sin imagen a revisar: ${products.length}`);
    if (!products.length) return;

    await page.goto(`${args.baseUrl.replace(/\/$/, "")}/admin`, { waitUntil: "domcontentloaded", timeout: 120000 });
    console.log("Se abrió el administrador. Si pide acceso, iniciá sesión en el navegador.");
    await waitForAdmin(page);
    await page.getByRole("button", { name: "Imagenes de productos", exact: true }).click({ force: true });
    await page.getByRole("button", { name: "Sin imagen", exact: true }).click({ force: true });
    let activeResolver = null;
    await page.exposeFunction("pfSelectCandidate", (index) => activeResolver?.(Number(index)));
    await page.exposeFunction("pfSkipCandidate", () => activeResolver?.(null));

    for (const product of products) {
      const candidates = await listCandidates(args.imageDir, product);
      if (!candidates.length) {
        console.log(`Sin candidatos: #${product.id} ${product.name}`);
        continue;
      }
      console.log(`\n#${product.id} ${product.name}\nCandidatos: ${candidates.length}`);
      const overlayCandidates = await candidatesForOverlay(candidates);
      const selectedIndex = await waitForSelection(page, product, overlayCandidates, (resolver) => { activeResolver = resolver; });
      activeResolver = null;
      await page.evaluate(() => document.getElementById("pf-local-image-picker")?.remove());
      if (selectedIndex === null) {
        console.log("Omitido por el usuario.");
        continue;
      }
      const chosen = candidates[selectedIndex];
      const card = page.locator("article").filter({ hasText: product.name }).first();
      await card.locator('input[type="file"]').setInputFiles(toLongPath(chosen.path));
      await page.waitForTimeout(3500);
      const check = await pool.query("select image from products where id = $1 limit 1", [product.id]);
      if (String(check.rows[0]?.image || "").trim()) console.log(`Cargada: ${chosen.name}`);
      else console.log(`No se confirmó la carga para #${product.id}.`);
    }
    await rl.question("Proceso terminado. Presioná Enter para cerrar el navegador...");
  } finally {
    rl.close();
    await browser.close();
    await pool.end();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
