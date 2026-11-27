import { copyFile, cp, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");
const packageRoot = path.join(projectRoot, "dist", "hostinger-source");

const rootItems = [
  "src",
  "public",
  "scripts",
  "package.json",
  "package-lock.json",
  "next.config.ts",
  "tsconfig.json",
  "eslint.config.mjs",
  "postcss.config.mjs",
  "next-env.d.ts",
  "README.md",
  "docs",
  "AGENTS.md",
  "CLAUDE.md",
  "docker-compose.yml",
  "render.yaml",
  ".gitignore",
];

const excludedScriptItems = [
  "scripts/capture-instagram-profile-tranches.mjs",
  "scripts/download-instagram-post-images.mjs",
  "scripts/download-instagram-unique-srcs.mjs",
  "scripts/export-instagram-profile-html.mjs",
  "scripts/instagram-image-robot.mjs",
  "scripts/instagram-image-robot-batches.mjs",
  "scripts/rename-img-new-2-by-ocr.mjs",
  "scripts/rename-img-new-2-rescue.mjs",
  "scripts/rename-instagram-images.mjs",
];

async function copyItem(item) {
  const source = path.join(projectRoot, item);
  const target = path.join(packageRoot, item);
  await cp(source, target, {
    recursive: true,
    dereference: true,
    filter: (candidate) => !["public/uploads", "public/traspaso"].includes(
      path.relative(projectRoot, candidate).split(path.sep).join("/"),
    ),
  });
}

async function main() {
  await rm(packageRoot, { recursive: true, force: true });
  await mkdir(packageRoot, { recursive: true });

  for (const item of rootItems) {
    await copyItem(item);
  }

  for (const item of excludedScriptItems) {
    await rm(path.join(packageRoot, item), { force: true });
  }

  // Las imágenes persistentes se mantienen en Hostinger y no deben viajar en
  // cada paquete de código ni sobrescribirse durante un redeploy.
  await rm(path.join(packageRoot, "public", "uploads"), { recursive: true, force: true });
  await rm(path.join(packageRoot, "public", "traspaso"), { recursive: true, force: true });

  const artifactsDirectory = path.join(projectRoot, "artifacts");
  const artifactFiles = await readdir(artifactsDirectory);
  const synchronizerFiles = artifactFiles
    .filter((file) => /^PintoFruta_Catalogo_Sincronizador_v\d+\.xlsm$/i.test(file))
    .sort((left, right) => {
      const leftVersion = Number(left.match(/_v(\d+)\.xlsm$/i)?.[1] ?? 0);
      const rightVersion = Number(right.match(/_v(\d+)\.xlsm$/i)?.[1] ?? 0);
      return rightVersion - leftVersion;
    });
  const synchronizerFile = synchronizerFiles[0];
  if (!synchronizerFile) throw new Error("No hay un sincronizador Excel para incluir en el paquete.");
  const downloadsDirectory = path.join(packageRoot, "public", "downloads");
  await mkdir(downloadsDirectory, { recursive: true });
  await copyFile(path.join(artifactsDirectory, synchronizerFile), path.join(downloadsDirectory, "Sincronizador de precios.xlsm"));

  // Keep the app icon from src/app/icon.png so production shows the Pintofruta logo
  // instead of the legacy favicon copied from public/assets.
  await rm(path.join(packageRoot, "src", "app", "favicon.ico"), { force: true });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
