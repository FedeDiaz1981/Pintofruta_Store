"use client";

import { useMemo, useRef, useState } from "react";
import Image from "next/image";
import { saveProductImage } from "@/app/admin/actions";
import type { ProductItem } from "@/domain/site-content";
import { publicAsset } from "@/lib/catalog";
import { createProductSearch } from "@/lib/search";

type ProductImageManagerProps = {
  products: ProductItem[];
  onClose: () => void;
  onImageSaved?: (productId: number, image: string | null) => void;
};

type ProductStatus = {
  loading?: boolean;
  error?: string;
  phase?: string;
  progress?: number;
};

type ImageFilter = "all" | "missing" | "with-image";
type ImageSource = "folder" | "explorer";

type ImageCandidate = {
  file: File;
  score: number;
  previewUrl: string;
};

type PendingImageChange = {
  file: File | null;
  previewUrl?: string;
};

function normalizedTokens(value: string) {
  const ignored = new Set(["de", "la", "el", "y", "en", "con", "sin", "para", "del", "los", "las", "una", "un"]);
  return [...new Set(
    value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter((token) => token.length > 2 && !ignored.has(token)),
  )];
}

function tokenMatches(productToken: string, fileToken: string) {
  if (productToken === fileToken) return true;
  if (productToken.length < 3 || fileToken.length < 3) return false;
  return productToken.startsWith(fileToken.slice(0, 3)) || fileToken.startsWith(productToken.slice(0, 3));
}

function rankCandidates(product: ProductItem, files: File[]) {
  const nameTokens = normalizedTokens(`${product.name} ${product.detail}`);
  const brandTokens = normalizedTokens(product.brand || "");
  const presentationTokens = normalizedTokens(product.presentation || "");

  return files
    .map((file) => {
      const fileTokens = normalizedTokens(`${file.name} ${file.webkitRelativePath || ""}`);
      const nameMatches = nameTokens.filter((token) => fileTokens.some((fileToken) => tokenMatches(token, fileToken))).length;
      const brandMatches = brandTokens.filter((token) => fileTokens.some((fileToken) => tokenMatches(token, fileToken))).length;
      const presentationMatches = presentationTokens.filter((token) => fileTokens.some((fileToken) => tokenMatches(token, fileToken))).length;
      const productText = normalizedTokens(product.name).slice(0, 8);
      const productTextMatches = productText.filter((token) => fileTokens.some((fileToken) => tokenMatches(token, fileToken))).length;
      return {
        file,
        score: nameMatches * 3 + brandMatches * 2 + presentationMatches + productTextMatches * 2,
      };
    })
    .sort((a, b) => b.score - a.score || a.file.name.localeCompare(b.file.name))
    .slice(0, 7);
}

function isImageFile(file: File) {
  return file.type.startsWith("image/") || /\.(avif|gif|jpe?g|png|webp|bmp|svg)$/i.test(file.name);
}

function readPreview(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error("No se pudo leer la imagen local."));
    reader.readAsDataURL(file);
  });
}

function fileKey(file: File) {
  return `${file.name}|${file.size}|${file.lastModified}`;
}

function uploadImage(file: File, product: ProductItem, onProgress: (progress: number) => void) {
  return new Promise<string>((resolve, reject) => {
    const request = new XMLHttpRequest();
    const formData = new FormData();
    formData.set("file", file);
    formData.set("scope", "products");
    // El ID queda al comienzo para identificar rápidamente el archivo en Hostinger.
    formData.set("fallbackName", `${product.id}-${product.name}`);

    request.open("POST", "/api/admin/upload-image");
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
      }
    });
    request.addEventListener("error", () => reject(new Error("No se pudo conectar con el servidor.")));
    request.addEventListener("abort", () => reject(new Error("La carga fue cancelada.")));
    request.addEventListener("load", () => {
      let payload: { ok?: boolean; publicUrl?: string; error?: string } = {};

      try {
        payload = JSON.parse(request.responseText) as typeof payload;
      } catch {
        payload = {};
      }

      if (request.status < 200 || request.status >= 300 || !payload.ok || !payload.publicUrl) {
        reject(new Error(payload.error || "No se pudo subir la imagen."));
        return;
      }

      onProgress(100);
      resolve(payload.publicUrl);
    });
    request.send(formData);
  });
}

export function ProductImageManager({ products, onClose, onImageSaved }: ProductImageManagerProps) {
  const [query, setQuery] = useState("");
  const [imageFilter, setImageFilter] = useState<ImageFilter>("all");
  const [imageSource, setImageSource] = useState<ImageSource>("folder");
  const [localProducts, setLocalProducts] = useState(products);
  const [statuses, setStatuses] = useState<Record<number, ProductStatus>>({});
  const [invalidImageIds, setInvalidImageIds] = useState<Set<number>>(new Set());
  const [folderFiles, setFolderFiles] = useState<File[]>([]);
  const [folderPreviewUrls, setFolderPreviewUrls] = useState<Record<string, string>>({});
  const [folderName, setFolderName] = useState("");
  const [pendingProduct, setPendingProduct] = useState<ProductItem | null>(null);
  const [candidates, setCandidates] = useState<ImageCandidate[]>([]);
  const [selectedCandidate, setSelectedCandidate] = useState<ImageCandidate | null>(null);
  const [candidateLoading, setCandidateLoading] = useState(false);
  const [pendingChanges, setPendingChanges] = useState<Record<number, PendingImageChange>>({});
  const folderInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const explorerProductRef = useRef<ProductItem | null>(null);
  const localProjectMode = typeof window !== "undefined" && ["localhost", "127.0.0.1"].includes(window.location.hostname);

  const filteredProducts = useMemo(() => {
    const matchesSearch = createProductSearch(query);

    return localProducts.filter((product) => {
      const pendingChange = pendingChanges[product.id];
      const hasImage = pendingChange?.file === null
        ? false
        : Boolean(pendingChange?.previewUrl || product.image?.trim()) && !invalidImageIds.has(product.id);
      const matchesImageFilter =
        imageFilter === "all" ||
        (imageFilter === "missing" && !hasImage) ||
        (imageFilter === "with-image" && hasImage);
      const matchesQuery = matchesSearch(product);

      return matchesImageFilter && matchesQuery;
    });
  }, [imageFilter, invalidImageIds, localProducts, pendingChanges, query]);

  const withImageCount = localProducts.filter((product) => {
    if (pendingChanges[product.id]?.file === null) return false;
    return Boolean(pendingChanges[product.id]?.previewUrl || product.image?.trim()) && !invalidImageIds.has(product.id);
  }).length;
  const loadingProduct = localProducts.find((product) => statuses[product.id]?.loading);
  const pendingChangeCount = Object.keys(pendingChanges).length;

  function setStatus(productId: number, status: ProductStatus) {
    setStatuses((current) => ({ ...current, [productId]: status }));
  }

  function openFolderPicker(product: ProductItem) {
    setPendingProduct(product);
    setSelectedCandidate(null);
    if (localProjectMode) {
      void showProjectCandidates(product);
      return;
    }
    if (folderFiles.length > 0) {
      void showCandidates(product, folderFiles);
      return;
    }
    openFolderInput();
  }

  function changeImageSource(source: ImageSource) {
    setImageSource(source);
    setPendingProduct(null);
    setCandidates([]);
    setSelectedCandidate(null);
  }

  function chooseProductImage(product: ProductItem) {
    if (imageSource === "folder") {
      openFolderPicker(product);
      return;
    }
    explorerProductRef.current = product;
    if (imageInputRef.current) {
      imageInputRef.current.value = "";
      imageInputRef.current.click();
    }
  }

  async function handleImageChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const product = explorerProductRef.current;
    explorerProductRef.current = null;
    if (product && file) await stageFile(product, file);
  }

  function openFolderInput() {
    // Limpiamos sólo antes de abrir el selector. Si se limpia después de leer
    // la carpeta, algunos navegadores invalidan las URLs blob de las vistas previas.
    if (folderInputRef.current) {
      folderInputRef.current.value = "";
      folderInputRef.current.click();
    }
  }

  async function handleFolderChange(event: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []).filter(isImageFile);
    setFolderFiles(files);
    const relativePath = files[0]?.webkitRelativePath;
    setFolderName(relativePath?.split("/")[0] || `${files.length} imágenes seleccionadas`);
    setSelectedCandidate(null);
    setFolderPreviewUrls({});
    if (pendingProduct) {
      void showCandidates(pendingProduct, files, {});
    }
  }

  async function showCandidates(product: ProductItem, files: File[], previewMap = folderPreviewUrls) {
    setCandidateLoading(true);
    try {
      const ranked = rankCandidates(product, files);
      const initialCandidates = ranked.map((candidate) => ({ ...candidate, previewUrl: "/assets/images/no-image.svg" }));
      setCandidates(initialCandidates);
      setCandidateLoading(false);
      for (const candidate of ranked) {
        try {
          const previewUrl = previewMap[fileKey(candidate.file)] || await readPreview(candidate.file);
          setCandidates((current) => current.map((item) => item.file === candidate.file ? { ...item, previewUrl } : item));
        } catch {
          // La tarjeta queda disponible por nombre aunque la vista previa falle.
        }
      }
      return;
      const candidatesWithPreviews: ImageCandidate[] = [];
      for (const candidate of ranked) {
        try {
          candidatesWithPreviews.push({
          ...candidate,
          // La URL de objeto es la fuente más confiable para previsualizar
          // archivos elegidos desde una carpeta local.
          previewUrl: previewMap[fileKey(candidate.file)] || await readPreview(candidate.file),
          });
        } catch {
          try {
            candidatesWithPreviews.push({ ...candidate, previewUrl: URL.createObjectURL(candidate.file) });
          } catch {
          }
          // Un archivo local no disponible no debe bloquear los demás candidatos.
        }
      }
      setCandidates(candidatesWithPreviews);
    } catch (error) {
      setCandidates([]);
      setStatus(product.id, {
        error: error instanceof Error ? error.message : "No se pudieron leer las imÃ¡genes locales.",
      });
    } finally {
      setCandidateLoading(false);
    }
  }

  async function showProjectCandidates(product: ProductItem) {
    setCandidateLoading(true);
    setCandidates([]);
    try {
      const query = `${product.name} ${product.detail || ""} ${product.brand || ""} ${product.presentation || ""}`;
      const response = await fetch(`/api/admin/local-images?q=${encodeURIComponent(query)}`, { cache: "no-store" });
      const payload = await response.json() as { ok?: boolean; results?: Array<{ name: string; score: number; url: string }>; error?: string };
      if (!response.ok || !payload.ok) throw new Error(payload.error || "No se pudo leer public/traspaso.");

      const loaded = await Promise.all((payload.results ?? []).map(async (item) => {
        const imageResponse = await fetch(item.url, { cache: "no-store" });
        if (!imageResponse.ok) throw new Error(`No se pudo leer ${item.name}.`);
        const blob = await imageResponse.blob();
        const file = new File([blob], item.name, { type: blob.type || "image/png" });
        return { file, score: item.score, previewUrl: item.url } satisfies ImageCandidate;
      }));
      setCandidates(loaded);
    } catch (error) {
      setCandidates([]);
      setStatus(product.id, { error: error instanceof Error ? error.message : "No se pudieron leer las imágenes locales." });
    } finally {
      setCandidateLoading(false);
    }
  }

  async function stageFile(product: ProductItem, file: File | undefined, previewUrl?: string) {
    if (!file) {
      return;
    }

    if (!isImageFile(file)) {
      setStatus(product.id, { error: "Elegí un archivo de imagen válido." });
      return;
    }

    try {
      const stablePreviewUrl = previewUrl || folderPreviewUrls[fileKey(file)] || await readPreview(file);
      setPendingChanges((current) => ({ ...current, [product.id]: { file, previewUrl: stablePreviewUrl } }));
    } catch (error) {
      setStatus(product.id, {
        error: error instanceof Error ? error.message : "No se pudo leer la imagen local.",
      });
      return;
    }
    setInvalidImageIds((current) => {
      const next = new Set(current);
      next.delete(product.id);
      return next;
    });
    setStatus(product.id, {});
  }

  function selectCandidate(candidate: ImageCandidate) {
    setSelectedCandidate(candidate);
  }

  function reloadCandidates() {
    if (!pendingProduct || candidateLoading) return;
    setSelectedCandidate(null);
    setCandidates([]);
    setFolderPreviewUrls({});
    if (localProjectMode) {
      void showProjectCandidates(pendingProduct);
      return;
    }
    if (folderFiles.length === 0) return;
    openFolderInput();
  }

  function confirmCandidate() {
    if (!pendingProduct || !selectedCandidate) return;
    const product = pendingProduct;
    const candidate = selectedCandidate;
    setPendingProduct(null);
    setCandidates([]);
    setSelectedCandidate(null);
    setCandidateLoading(false);
    void stageFile(product, candidate.file, candidate.previewUrl);
  }

  async function handleDelete(product: ProductItem) {
    if (!window.confirm(`¿Borrar la imagen de ${product.name}?`)) {
      return;
    }

    setPendingChanges((current) => ({ ...current, [product.id]: { file: null } }));
    setInvalidImageIds((current) => new Set(current).add(product.id));
    setStatus(product.id, {});
  }

  async function applyPendingChanges() {
    const entries = Object.entries(pendingChanges) as Array<[string, PendingImageChange]>;
    if (entries.length === 0) return;

    for (const [productIdText, change] of entries) {
      const productId = Number(productIdText);
      const product = localProducts.find((item) => item.id === productId);
      if (!product) continue;

      setStatus(productId, { loading: true, phase: change.file ? "Subiendo imagen" : "Quitando imagen", progress: 0 });
      try {
        const publicUrl = change.file
          ? await uploadImage(change.file, product, (progress) => setStatus(productId, { loading: true, phase: "Subiendo imagen", progress }))
          : null;
        setStatus(productId, { loading: true, phase: "Guardando cambios", progress: 100 });
        await saveProductImage(productId, publicUrl, product.image ?? null);
        onImageSaved?.(productId, publicUrl);
        setLocalProducts((current) => current.map((item) => item.id === productId ? { ...item, image: publicUrl ?? undefined } : item));
        setPendingChanges((current) => {
          const next = { ...current };
          delete next[productId];
          return next;
        });
        setStatus(productId, {});
      } catch (error) {
        setStatus(productId, { error: error instanceof Error ? error.message : "No se pudo aplicar el cambio." });
      }
    }
  }

  return (
    <div className="relative flex max-h-[calc(100svh-5rem)] w-full max-w-7xl flex-col overflow-hidden rounded-[30px] border border-[var(--pf-border-soft)] bg-[#fbf8f1] shadow-[0_40px_120px_rgba(74,57,38,0.28)]">
      <div className="flex flex-col gap-5 border-b border-[var(--pf-border-soft)] px-6 py-6 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-[11px] font-black uppercase tracking-[0.34em] text-[var(--pf-secondary)]">Catalogo visual</p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <h2 className="text-3xl font-black tracking-tight text-[var(--pf-text)]">Imagenes de productos</h2>
            {imageSource === "folder" && (localProjectMode ? (
              <span className="rounded-full border border-[var(--pf-border-soft)] bg-white px-4 py-2 text-xs font-black text-[var(--pf-primary-darker)]">Imágenes locales: public/traspaso</span>
            ) : (
              <button
                type="button"
                onClick={openFolderInput}
                className="rounded-full border border-[var(--pf-border-soft)] bg-white px-4 py-2 text-xs font-black text-[var(--pf-primary-darker)] transition hover:bg-[#fff4e5]"
              >
                {folderName ? "Cambiar carpeta" : "Seleccionar carpeta local"}
              </button>
            ))}
            <button
              type="button"
              disabled={pendingChangeCount === 0 || Boolean(loadingProduct)}
              onClick={() => void applyPendingChanges()}
              className="rounded-full bg-[var(--pf-primary)] px-4 py-2 text-xs font-black text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Aplicar cambios{pendingChangeCount > 0 ? ` (${pendingChangeCount})` : ""}
            </button>
          </div>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-[var(--pf-muted)]">
            {imageSource === "folder"
              ? "Revisá la imagen actual de cada producto y elegí una candidata de la carpeta de imágenes."
              : "Pulsá Reemplazar o Cargar imagen para elegir un archivo de tu equipo. Después presioná Aplicar cambios para guardarlo."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Origen de las imágenes">
            {([["folder", "Carpeta de imágenes"], ["explorer", "Usar explorador"]] as const).map(([source, label]) => (
              <button
                key={source}
                type="button"
                aria-pressed={imageSource === source}
                disabled={Boolean(loadingProduct)}
                onClick={() => changeImageSource(source)}
                className={`rounded-full border px-4 py-2 text-xs font-black transition disabled:opacity-50 ${imageSource === source ? "border-[var(--pf-primary)] bg-[var(--pf-primary)] text-white" : "border-[var(--pf-border-soft)] bg-white text-[var(--pf-primary-darker)] hover:bg-[#fff4e5]"}`}
              >{label}</button>
            ))}
          </div>
          {imageSource === "folder" && folderName ? <p className="mt-2 text-xs font-semibold text-[var(--pf-primary-darker)]">Carpeta: {folderName} · {folderFiles.length} imágenes disponibles</p> : null}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="self-start rounded-full border border-[var(--pf-border-soft)] bg-white px-5 py-2.5 text-sm font-semibold text-[var(--pf-primary-darker)] transition hover:bg-[rgba(248,242,232,0.6)]"
        >
          Cerrar
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="mb-6 grid gap-3 sm:grid-cols-3">
          <div className="rounded-[22px] border border-[var(--pf-border-soft)] bg-white p-4">
            <p className="text-[10px] font-black uppercase tracking-[0.24em] text-[var(--pf-muted)]">Productos</p>
            <p className="mt-2 text-2xl font-black text-[var(--pf-text)]">{localProducts.length}</p>
          </div>
          <div className="rounded-[22px] border border-[var(--pf-border-soft)] bg-white p-4">
            <p className="text-[10px] font-black uppercase tracking-[0.24em] text-[var(--pf-muted)]">Con imagen</p>
            <p className="mt-2 text-2xl font-black text-[var(--pf-text)]">{withImageCount}</p>
          </div>
          <div className="rounded-[22px] border border-[var(--pf-border-soft)] bg-white p-4">
            <p className="text-[10px] font-black uppercase tracking-[0.24em] text-[var(--pf-muted)]">Sin imagen</p>
            <p className="mt-2 text-2xl font-black text-[var(--pf-text)]">{localProducts.length - withImageCount}</p>
          </div>
        </div>

        <label className="mb-6 flex h-14 items-center rounded-full border border-[var(--pf-border-soft)] bg-white px-5 text-[var(--pf-muted)] shadow-[0_8px_22px_rgba(58,44,25,0.06)]">
          <span className="text-sm">Buscar</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="ml-3 flex-1 bg-transparent text-sm text-[var(--pf-text)] outline-none placeholder:text-[var(--pf-muted)]"
            placeholder="ID, nombre, descripción o marca"
          />
        </label>

        <div className="mb-6 flex flex-wrap gap-2">
          {([
            ["all", "Todos"],
            ["missing", "Sin imagen"],
            ["with-image", "Con imagen"],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setImageFilter(value)}
              className={`rounded-full px-5 py-2.5 text-xs font-black transition ${
                imageFilter === value
                  ? "bg-[var(--pf-primary)] text-white shadow-[0_10px_22px_rgba(168,109,69,0.2)]"
                  : "border border-[var(--pf-border-soft)] bg-white text-[var(--pf-primary-darker)] hover:bg-[#fff4e5]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          aria-label="Elegir imagen del equipo"
          className="sr-only"
          onChange={(event) => void handleImageChange(event)}
        />

        <input
          ref={folderInputRef}
          type="file"
          multiple
          accept="image/*"
          className="sr-only"
          onChange={handleFolderChange}
          // Chromium/Edge expose the selected directory through this non-standard attribute.
          {...({ webkitdirectory: "" } as Record<string, string>)}
        />

        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {filteredProducts.map((product) => {
            const status = statuses[product.id] ?? {};
            const pendingChange = pendingChanges[product.id];
            const hasImage = pendingChange?.file === null
              ? false
              : Boolean(pendingChange?.previewUrl || product.image?.trim()) && !invalidImageIds.has(product.id);
            const imageSource = pendingChange?.previewUrl || (hasImage ? publicAsset(product.image) : "/assets/images/no-image.svg");

            return (
              <article key={product.id} className="overflow-hidden rounded-[26px] border border-[var(--pf-border-soft)] bg-white shadow-[0_12px_30px_rgba(58,44,25,0.08)]">
                <div className="relative flex h-52 items-center justify-center bg-[linear-gradient(135deg,#f8f0e4,#eee1ce)] p-5">
                  <Image
                    src={imageSource}
                    alt={hasImage ? product.name : "Sin imagen"}
                    fill
                    unoptimized
                    sizes="(max-width: 640px) 100vw, (max-width: 1280px) 50vw, 25vw"
                    className={`object-contain ${hasImage ? "" : "p-10 opacity-70"}`}
                    onError={() => setInvalidImageIds((current) => new Set(current).add(product.id))}
                  />
                  <span className={`absolute left-4 top-4 rounded-full px-3 py-1 text-[10px] font-black uppercase tracking-[0.16em] ${hasImage ? "bg-[#e5f3e8] text-[#34734a]" : "bg-white/90 text-[var(--pf-muted)]"}`}>
                    {pendingChange ? "Pendiente" : hasImage ? "Con imagen" : "Sin imagen"}
                  </span>
                </div>

                <div className="p-5">
                  <p className="break-words text-lg font-black leading-6 text-[var(--pf-text)]">{product.name}</p>

                  <div className="mt-5 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={status.loading}
                      onClick={() => chooseProductImage(product)}
                      className="inline-flex cursor-pointer items-center justify-center rounded-full bg-[linear-gradient(180deg,var(--pf-primary-soft),var(--pf-primary))] px-4 py-2.5 text-xs font-black text-white transition hover:brightness-105 disabled:cursor-wait disabled:opacity-60"
                    >
                      {status.loading ? "Procesando..." : hasImage ? "Reemplazar" : "Cargar imagen"}
                    </button>
                    {hasImage ? (
                      <button
                        type="button"
                        disabled={status.loading}
                        onClick={() => void handleDelete(product)}
                        className="rounded-full border border-[rgba(111,69,40,0.18)] bg-white px-4 py-2.5 text-xs font-black text-[var(--pf-primary-darker)] transition hover:bg-[#fff4e5] disabled:cursor-wait disabled:opacity-60"
                      >
                        Borrar
                      </button>
                    ) : null}
                  </div>
                  {status.error ? <p className="mt-3 text-xs font-semibold leading-5 text-[#a43e32]">{status.error}</p> : null}
                </div>
              </article>
            );
          })}
        </div>

        {filteredProducts.length === 0 ? (
          <div className="rounded-[24px] border border-dashed border-[var(--pf-border-soft)] bg-white px-5 py-10 text-center text-sm text-[var(--pf-muted)]">
            No hay productos que coincidan con la busqueda.
          </div>
        ) : null}
      </div>

      {pendingProduct && (candidateLoading || candidates.length > 0 || folderFiles.length > 0) ? (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#2d1f14b8] px-6 backdrop-blur-sm">
          <div className="max-h-[88%] w-full max-w-4xl overflow-y-auto rounded-[28px] border border-[var(--pf-border-soft)] bg-[#fbf8f1] p-6 shadow-[0_30px_100px_rgba(45,31,20,0.3)]">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-[11px] font-black uppercase tracking-[0.28em] text-[var(--pf-secondary)]">Selección manual</p>
                <h3 className="mt-2 text-2xl font-black text-[var(--pf-text)]">Elegí la imagen correcta</h3>
                <p className="mt-2 text-sm leading-6 text-[var(--pf-muted)]">Los resultados están ordenados sólo por coincidencia de texto. No se reemplazará nada hasta que hagas clic en una imagen.</p>
                <p className="mt-2 text-xs font-semibold text-[var(--pf-primary-darker)]">{pendingProduct.name}</p>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" disabled={candidateLoading || folderFiles.length === 0} onClick={reloadCandidates} className="rounded-full border border-[var(--pf-border-soft)] bg-white px-4 py-2 text-sm font-semibold text-[var(--pf-primary-darker)] disabled:cursor-not-allowed disabled:opacity-50">Recargar carpeta e imágenes</button>
                <button type="button" onClick={() => { setPendingProduct(null); setCandidates([]); }} className="rounded-full border border-[var(--pf-border-soft)] bg-white px-4 py-2 text-sm font-semibold text-[var(--pf-primary-darker)]">Cerrar</button>
              </div>
            </div>
            {candidateLoading ? <p className="mt-5 text-sm text-[var(--pf-muted)]">Buscando coincidencias en la carpeta seleccionada...</p> : null}
            {!candidateLoading && candidates.length === 0 ? <p className="mt-5 rounded-2xl border border-dashed border-[var(--pf-border-soft)] bg-white p-5 text-sm text-[var(--pf-muted)]">No encontré imágenes con coincidencia de texto para este producto. Podés elegir otra carpeta.</p> : null}
            <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {candidates.map((candidate) => (
                <button key={`${candidate.file.name}-${candidate.file.size}`} type="button" onClick={() => selectCandidate(candidate)} className={`overflow-hidden rounded-2xl border bg-white text-left transition hover:-translate-y-0.5 hover:border-[var(--pf-primary)] hover:shadow-lg ${selectedCandidate?.file === candidate.file ? "border-[var(--pf-primary)] ring-2 ring-[var(--pf-primary-soft)]" : "border-[var(--pf-border-soft)]"}`}>
                  <div className="relative h-40 bg-[#f1e8dc]">
                    <img src={candidate.previewUrl} alt={candidate.file.name} className="h-full w-full object-contain" />
                  </div>
                  <div className="p-3"><p className="line-clamp-3 text-xs font-bold text-[var(--pf-text)]">{candidate.file.name}</p><p className="mt-2 text-[10px] font-black uppercase tracking-[0.16em] text-[var(--pf-secondary)]">Coincidencia: {candidate.score}</p></div>
                </button>
              ))}
            </div>
            <div className="mt-5 flex flex-wrap gap-2">
              <button type="button" disabled={!selectedCandidate} onClick={confirmCandidate} className="rounded-full bg-[var(--pf-primary)] px-5 py-2.5 text-xs font-black text-white disabled:cursor-not-allowed disabled:opacity-50">Cargar imagen seleccionada</button>
              <button type="button" onClick={openFolderInput} className="rounded-full border border-[var(--pf-border-soft)] bg-white px-4 py-2.5 text-xs font-black text-[var(--pf-primary-darker)]">Elegir otra carpeta</button>
            </div>
          </div>
        </div>
      ) : pendingProduct ? (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#2d1f14b8] px-6 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-[28px] border border-[var(--pf-border-soft)] bg-[#fbf8f1] p-7 text-center shadow-[0_30px_100px_rgba(45,31,20,0.3)]">
            <h3 className="text-2xl font-black text-[var(--pf-text)]">Seleccioná la carpeta de imágenes</h3>
            <p className="mt-3 text-sm leading-6 text-[var(--pf-muted)]">Se leerán sólo los archivos de imagen de esa carpeta. Después podrás elegir manualmente el candidato para {pendingProduct.name}.</p>
            <button type="button" onClick={openFolderInput} className="mt-5 rounded-full bg-[var(--pf-primary)] px-5 py-3 text-sm font-black text-white">Seleccionar carpeta</button>
            <button type="button" onClick={() => setPendingProduct(null)} className="ml-2 rounded-full border border-[var(--pf-border-soft)] bg-white px-5 py-3 text-sm font-black text-[var(--pf-primary-darker)]">Cancelar</button>
          </div>
        </div>
      ) : null}

      {loadingProduct ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#2d1f14b8] px-6 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-[28px] border border-[var(--pf-border-soft)] bg-[#fbf8f1] p-7 text-center shadow-[0_30px_100px_rgba(45,31,20,0.3)]">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[rgba(168,109,69,0.12)]">
              <span className="h-8 w-8 animate-spin rounded-full border-4 border-[var(--pf-primary-soft)] border-t-[var(--pf-primary)]" />
            </div>
            <p className="mt-5 text-[11px] font-black uppercase tracking-[0.3em] text-[var(--pf-secondary)]">
              {statuses[loadingProduct.id]?.phase || "Carga en curso"}
            </p>
            <h3 className="mt-2 text-2xl font-black tracking-tight text-[var(--pf-text)]">Estamos procesando la imagen</h3>
            {typeof statuses[loadingProduct.id]?.progress === "number" ? (
              <div className="mt-5">
                <div className="flex items-center justify-between text-xs font-black text-[var(--pf-primary-darker)]">
                  <span>Progreso</span>
                  <span>{statuses[loadingProduct.id]?.progress}%</span>
                </div>
                <div className="mt-2 h-3 overflow-hidden rounded-full bg-[rgba(168,109,69,0.14)]">
                  <div
                    className="h-full rounded-full bg-[linear-gradient(90deg,var(--pf-primary-soft),var(--pf-primary))] transition-[width] duration-200"
                    style={{ width: `${statuses[loadingProduct.id]?.progress}%` }}
                  />
                </div>
              </div>
            ) : null}
            <p className="mt-3 text-sm leading-6 text-[var(--pf-muted)]">
              La carga puede tardar unos minutos. No cierres esta ventana ni vuelvas a seleccionar otra imagen hasta que termine.
            </p>
            <p className="mt-4 truncate text-xs font-semibold text-[var(--pf-primary-darker)]">{loadingProduct.name}</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
