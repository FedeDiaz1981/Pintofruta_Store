import { readdir } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";

const IMAGE_EXTENSIONS = new Set([".avif", ".gif", ".jpeg", ".jpg", ".jfif", ".png", ".webp", ".bmp", ".svg"]);

function tokens(value: string) {
  return [...new Set(value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((item) => item.length > 2))];
}

function matches(a: string, b: string) {
  if (a === b) return true;
  if (a.length < 3 || b.length < 3) return false;
  return a.startsWith(b.slice(0, 3)) || b.startsWith(a.slice(0, 3));
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get("q")?.trim() || "";
  const productTokens = tokens(query);
  const root = path.join(process.cwd(), "public", "traspaso");

  try {
    const entries = await readdir(root, { withFileTypes: true });
    const results = entries
      .filter((entry) => entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
      .map((entry) => {
        const fileTokens = tokens(entry.name);
        const score = productTokens.reduce((total, token) => total + (fileTokens.some((fileToken) => matches(token, fileToken)) ? 1 : 0), 0);
        return { name: entry.name, score, url: `/traspaso/${encodeURIComponent(entry.name)}` };
      })
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
      .slice(0, 7);

    return NextResponse.json({ ok: true, results });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "No se pudo leer public/traspaso." }, { status: 500 });
  }
}
