"use client";

import Image from "next/image";
import { Plus } from "lucide-react";
import { useState, type MouseEvent } from "react";
import { useViewer } from "@/components/auth/viewer-provider";
import { useCart } from "@/components/cart/cart-context";
import { CartAddButton } from "@/components/cart/cart-add-button";
import type { ProductItem } from "@/domain/site-content";
import { formatCurrency, isNewArrival, publicAsset } from "@/lib/catalog";
import { resolveProductUnitPrice } from "@/lib/pricing";

function getInventoryLabel(product: ProductItem) {
  if (product.soldOut) {
    return "Agotado";
  }

  return null;
}

export function ProductCard({
  product,
  onSelect,
}: {
  product: ProductItem;
  onSelect?: (product: ProductItem) => void;
}) {
  const [quickQuantity, setQuickQuantity] = useState(1);
  const { items, addItem, updateQuantity, removeItem } = useCart();
  const viewer = useViewer();
  const isNew = isNewArrival({
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
  });
  const inventoryLabel = getInventoryLabel(product);
  const isOutOfStock = Boolean(product.soldOut);
  const cartQuantity = items.find((item) => item.kind === "product" && item.sku === product.sku)?.quantity ?? 0;
  const unitPrice = resolveProductUnitPrice(product, viewer);
  const cartSubtotal = cartQuantity * unitPrice;
  const [mobileControlsOpen, setMobileControlsOpen] = useState(false);

  const stopCardClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const addMobileUnit = (event: MouseEvent) => {
    stopCardClick(event);
    if (isOutOfStock) return;
    addItem(product, 1);
    setMobileControlsOpen(true);
  };

  const decreaseMobileUnit = (event: MouseEvent) => {
    stopCardClick(event);
    if (cartQuantity <= 1) {
      removeItem(product.sku);
      setMobileControlsOpen(false);
      return;
    }
    updateQuantity(product.sku, cartQuantity - 1);
  };

  return (
    <>
    <article className="group hidden h-full min-h-[24.5rem] min-w-0 flex-col overflow-hidden rounded-[1.5rem] border border-[rgba(74,57,38,0.16)] bg-white shadow-[0_10px_28px_rgba(74,57,38,0.08)] transition duration-300 hover:-translate-y-1 hover:shadow-[0_18px_38px_rgba(74,57,38,0.14)] md:flex">
      <button
        type="button"
        onClick={() => {
          if (!isOutOfStock) {
            onSelect?.(product);
          }
        }}
        className={`block w-full text-left ${isOutOfStock ? "cursor-not-allowed" : ""}`}
        disabled={isOutOfStock}
        aria-disabled={isOutOfStock}
      >
        <div className="relative h-60 w-full overflow-hidden bg-[linear-gradient(180deg,rgba(252,249,243,1),rgba(246,240,230,1))] md:h-64">
          <div className="absolute left-3 top-3 z-10">
            {isNew ? (
              <span className="inline-flex items-center justify-center rounded-full border border-[rgba(168,109,69,0.2)] bg-[rgba(129,84,44,0.96)] px-4 py-2 text-[10px] font-black uppercase tracking-[0.18em] text-white shadow-[0_10px_20px_rgba(74,57,38,0.18)]">
                Novedad
              </span>
            ) : null}
          </div>

          <div className="absolute right-3 top-3 z-10">
            {isOutOfStock ? (
              <span className="inline-flex items-center justify-center rounded-full border border-[rgba(216,75,57,0.18)] bg-[#d84b39] px-4 py-2 text-[10px] font-black uppercase tracking-[0.18em] text-white shadow-[0_10px_20px_rgba(74,57,38,0.18)]">
                {inventoryLabel ?? "Agotado"}
              </span>
            ) : null}
          </div>

          <div className="absolute inset-0 p-4">
            <div className="relative h-full w-full overflow-hidden rounded-[1.15rem] bg-[rgba(255,255,255,0.94)] shadow-[0_18px_36px_rgba(74,57,38,0.10)]">
              <Image
                src={publicAsset(product.image)}
                alt={product.name}
                fill
                className="mx-auto max-w-60 object-contain p-4 md:max-w-64"
                sizes="(max-width: 767px) 240px, 256px"
              />
            </div>
          </div>
        </div>
      </button>

      <div className="flex flex-1 flex-col justify-between gap-3 border-t border-[rgba(74,57,38,0.08)] px-4 py-4">
        <button
          type="button"
          onClick={() => {
            if (!isOutOfStock) {
              onSelect?.(product);
            }
          }}
          className={`min-w-0 w-full text-center ${isOutOfStock ? "cursor-not-allowed" : ""}`}
          disabled={isOutOfStock}
          aria-disabled={isOutOfStock}
        >
          <h3 title={product.name} className="line-clamp-2 min-w-0 w-full whitespace-normal text-balance text-[0.92rem] font-semibold leading-[1.25] tracking-normal text-[var(--pf-text)] [overflow-wrap:anywhere] sm:text-[0.96rem] md:line-clamp-3 md:min-h-[3.6rem]">
            {product.name}
          </h3>
          {product.presentation ? (
            <p className="mt-1 line-clamp-1 text-[11px] uppercase tracking-[0.16em] text-[var(--pf-muted)]">
              {product.presentation}
            </p>
          ) : null}
          {cartQuantity > 0 ? (
            <span className="mt-2 inline-flex rounded-full border border-[rgba(168,109,69,0.18)] bg-[rgba(168,109,69,0.09)] px-3 py-1 text-[11px] font-bold text-[var(--pf-primary-darker)]">
              Ya agregaste {cartQuantity} · {formatCurrency(cartSubtotal)}
            </span>
          ) : null}
        </button>

        <div className="flex items-center justify-between gap-3 rounded-[1.1rem] border border-[rgba(168,109,69,0.14)] bg-[rgba(255,251,245,0.8)] p-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setQuickQuantity((current) => Math.max(1, current - 1))}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[rgba(168,109,69,0.16)] bg-white text-sm font-bold text-[var(--pf-text)] transition hover:bg-[rgba(248,242,232,0.95)]"
              aria-label="Disminuir cantidad"
            >
              -
            </button>
            <span className="min-w-8 text-center text-sm font-bold text-[var(--pf-text)]">{quickQuantity}</span>
            <button
              type="button"
              onClick={() => setQuickQuantity((current) => current + 1)}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[rgba(168,109,69,0.16)] bg-white text-sm font-bold text-[var(--pf-text)] transition hover:bg-[rgba(248,242,232,0.95)]"
              aria-label="Aumentar cantidad"
            >
              +
            </button>
          </div>

          <CartAddButton
            product={product}
            quantity={quickQuantity}
            className="rounded-full px-4 py-2 text-xs font-semibold normal-case shadow-none"
            disabled={isOutOfStock}
            onClick={() => setQuickQuantity(1)}
          >
            {isOutOfStock ? "Agotado" : "Agregar"}
          </CartAddButton>
        </div>
      </div>
    </article>

    <article className="relative flex min-w-0 flex-col overflow-hidden rounded-[0.9rem] border border-[rgba(74,57,38,0.14)] bg-white shadow-[0_5px_16px_rgba(74,57,38,0.08)] md:hidden">
      <button
        type="button"
        onClick={() => {
          if (!isOutOfStock) onSelect?.(product);
        }}
        className={`block w-full text-left ${isOutOfStock ? "cursor-not-allowed" : ""}`}
        disabled={isOutOfStock}
        aria-disabled={isOutOfStock}
      >
        <div className="relative aspect-square w-full overflow-hidden bg-[linear-gradient(180deg,rgba(252,249,243,1),rgba(246,240,230,1))]">
          <div className="absolute inset-1.5 overflow-hidden rounded-[0.7rem] bg-white">
            <Image
              src={publicAsset(product.image)}
              alt={product.name}
              fill
              className="object-contain p-1.5"
              sizes="33vw"
            />
          </div>

          {isOutOfStock ? (
            <span className="absolute left-1.5 top-1.5 rounded-full bg-[#d84b39] px-1.5 py-1 text-[7px] font-black uppercase tracking-[0.08em] text-white">
              Agotado
            </span>
          ) : null}
        </div>
      </button>

      {!isOutOfStock ? (
        mobileControlsOpen && cartQuantity > 0 ? (
          <div className="absolute right-1.5 top-1.5 z-20 flex items-center gap-1 rounded-full border border-[rgba(74,57,38,0.12)] bg-white/95 p-1 shadow-[0_5px_14px_rgba(74,57,38,0.18)] backdrop-blur">
            <button type="button" onClick={decreaseMobileUnit} className="flex h-6 w-6 items-center justify-center rounded-full text-sm font-bold text-[var(--pf-text)]" aria-label="Restar una unidad">−</button>
            <span className="min-w-4 text-center text-xs font-black text-[var(--pf-text)]">{cartQuantity}</span>
            <button type="button" onClick={addMobileUnit} className="flex h-6 w-6 items-center justify-center rounded-full text-sm font-bold text-[var(--pf-primary-darker)]" aria-label="Sumar una unidad">+</button>
          </div>
        ) : (
          <button type="button" onClick={addMobileUnit} className="absolute right-1.5 top-1.5 z-20 flex h-8 w-8 items-center justify-center rounded-full bg-[var(--pf-primary)] text-white shadow-[0_5px_12px_rgba(74,57,38,0.2)]" aria-label={`Agregar ${product.name} al carrito`}>
            <Plus className="size-5" strokeWidth={2.5} />
          </button>
        )
      ) : null}

      <button
        type="button"
        onClick={() => {
          if (!isOutOfStock) onSelect?.(product);
        }}
        className={`min-w-0 px-2 pb-2.5 pt-2 text-left ${isOutOfStock ? "cursor-not-allowed" : ""}`}
        disabled={isOutOfStock}
        aria-disabled={isOutOfStock}
      >
        <h3 title={product.name} className="text-[0.72rem] font-bold leading-[1.15] text-[var(--pf-text)] [overflow-wrap:anywhere]">
          {product.name}
        </h3>
        <p className="mt-1 line-clamp-1 text-[0.64rem] leading-tight text-[var(--pf-muted)]">
          {product.description || product.presentation || "Producto"}
        </p>
        <p className="mt-1 text-[0.78rem] font-black leading-none text-[var(--pf-primary-darker)]">
          {formatCurrency(unitPrice)}
        </p>
      </button>
    </article>
    </>
  );
}
