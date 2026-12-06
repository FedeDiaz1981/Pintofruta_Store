"use server";

import { revalidatePath } from "next/cache";
import { postgresPool } from "@/infrastructure/db/postgres";
import { allocateProductIds, ensureProductIdSequence } from "@/infrastructure/db/product-ids";
import { createSupabaseServiceClient, requireAdminViewer } from "@/infrastructure/auth/pintofruta-auth";
import { siteContentSchemaSql } from "@/infrastructure/site-content/schema";
import { normalizeText } from "@/lib/catalog";
import { resolveCategoryIconKey } from "@/lib/category-icons";
import { HERO_IMAGE_LINK_ERROR, resolveHeroImageHref } from "@/lib/hero-links";
import { getProductFieldErrors, parseProductCategoryIds, PRODUCT_INTEGER_MAX, type ProductFieldErrors, type ProductSaveResult } from "@/lib/product-validation";
import { deleteStoredImage } from "@/infrastructure/storage/supabase-storage";
import { enabled, maintenanceAdminPath } from "@/lib/maintenance";
import type { AdminTableKey } from "@/application/admin-crud";
import type { PoolClient } from "pg";

type PayloadRecord = Record<string, string | number | boolean | null | undefined>;

const CLEAR_IMAGE_VALUE = "__pf_clear_image__";

class ProductValidationError extends Error {
  constructor(readonly errors: ProductFieldErrors, message = "Revis\u00e1 los campos marcados.") {
    super(message);
  }
}

function adminLog(stage: string, details: Record<string, unknown> = {}) {
  console.info(`[admin-action] ${stage}`, details);
}

function toBoolean(value: unknown) {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "number") {
    return value !== 0;
  }

  if (typeof value === "string") {
    return value === "true" || value === "on" || value === "1";
  }

  return false;
}

function toNumber(value: unknown) {
  if (typeof value === "number") {
    return value;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toStringValue(value: unknown) {
  if (value == null) {
    return "";
  }

  return String(value).trim();
}

function resolveFileValue(value: unknown, existingValue: string | null = null) {
  const normalized = toStringValue(value);

  if (normalized === CLEAR_IMAGE_VALUE) {
    return null;
  }

  if (normalized) {
    return normalized;
  }

  return existingValue;
}

function slugify(value: string) {
  return normalizeText(value).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function parseTemplateRowMap(value: unknown) {
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
      }

      return Object.entries(parsed as Record<string, unknown>).reduce<Record<string, number>>((acc, [key, currentValue]) => {
        const rowNumber = Math.floor(toNumber(currentValue));
        if (key && rowNumber > 0) {
          acc[key] = rowNumber;
        }
        return acc;
      }, {});
    } catch {
      return {};
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    return Object.entries(value as Record<string, unknown>).reduce<Record<string, number>>((acc, [key, currentValue]) => {
      const rowNumber = Math.floor(toNumber(currentValue));
      if (key && rowNumber > 0) {
        acc[key] = rowNumber;
      }
      return acc;
    }, {});
  }

  return {};
}

function generateSku(id: number) {
  return `PF${String(id).padStart(4, "0")}`;
}

function isTransientConnectionError(error: unknown) {
  if (!(error instanceof Error)) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    message.includes("connection closed") ||
    message.includes("connection terminated unexpectedly") ||
    message.includes("terminating connection") ||
    message.includes("socket hang up") ||
    message.includes("econnreset") ||
    message.includes("etimedout") ||
    message.includes("econnrefused") ||
    message.includes("enotfound") ||
    message.includes("enetunreach")
  );
}

type PackItemDraft = {
  productId: number;
  quantity: number;
  order: number;
};

function getJsonPayload(formData: FormData): PayloadRecord {
  const raw = formData.get("payload_json");

  if (typeof raw !== "string" || !raw.trim()) {
    return {};
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as PayloadRecord : {};
  } catch {
    return {};
  }
}

async function ensureDatabase() {
  if (!postgresPool) {
    throw new Error("DATABASE_URL no está configurada.");
  }

  await postgresPool.query(siteContentSchemaSql);
}

async function nextNumericId(table: string) {
  if (table === "products") return (await allocateProductIds(postgresPool!, 1))[0];
  const result = await postgresPool!.query<{ next_id: number }>(`select coalesce(max(id), 0) + 1 as next_id from ${table}`);
  return result.rows[0]?.next_id ?? 1;
}

async function resolveTextId(table: string, providedId: string, fallbackParts: string[]) {
  const normalized = toStringValue(providedId);
  if (normalized) {
    return normalized;
  }

  const generated = slugify(fallbackParts.filter(Boolean).join("-"));
  if (generated) {
    return generated;
  }

  const nextId = await nextNumericId(table);
  return String(nextId);
}

async function saveProduct(record: PayloadRecord) {
  const errors = getProductFieldErrors(record);
  if (Object.keys(errors).length > 0) throw new ProductValidationError(errors);
  const providedId = record.id == null || record.id === "" ? 0 : toNumber(record.id);
  if (record.id != null && record.id !== "" && (!Number.isInteger(providedId) || providedId <= 0 || providedId > PRODUCT_INTEGER_MAX)) {
    throw new ProductValidationError({}, "El ID del producto no es v\u00e1lido. Volv\u00e9 a abrir el formulario.");
  }
  const existingResult = providedId
    ? await postgresPool!.query<{
        sku: string;
        presentation: string;
        category_id: number;
        category_name: string;
        category_ids: unknown;
        category_names: unknown;
        status: string;
        sold_out: boolean | null;
        image: string | null;
        featured_priority: number | null;
        trending: boolean | null;
        stock: number | null;
        views_count: number | null;
        sales_count: number | null;
        description: string | null;
        source_section: string | null;
        template_row_map: unknown;
      }>(
        `select sku, presentation, category_id, category_name, category_ids, category_names, status, sold_out, image,
                featured_priority, stock, views_count, sales_count, description, source_section, template_row_map
         from products
         where id = $1 and deleted_at is null
         limit 1`,
        [providedId],
      )
    : null;
  const existing = existingResult?.rows[0];
  if (providedId && !existing) {
    throw new ProductValidationError({}, "El producto ya no existe. Cerr\u00e1 el formulario y actualiz\u00e1 el listado.");
  }
  const categoryIds = parseProductCategoryIds(record.categoryIds)!;

  const categoryResult = await postgresPool!.query<{ id: number; name: string }>(
    `select id, name from categories where id = any($1::int[]) and deleted_at is null order by id`,
    [categoryIds],
  );
  const categoryMap = new Map(categoryResult.rows.map((row) => [row.id, row.name]));
  if (categoryIds.some((categoryId) => !categoryMap.has(categoryId))) {
    throw new ProductValidationError({ categoryIds: "Una categor\u00eda seleccionada ya no existe. Volv\u00e9 a seleccionarla." });
  }
  const categoryNames = categoryIds.map((categoryId) => categoryMap.get(categoryId)!);
  const brand = toStringValue(record.brand);
  const brandResult = await postgresPool!.query("select name from brands where name = $1 limit 1", [brand]);
  if (brandResult.rows.length === 0) {
    throw new ProductValidationError({ brand: "La marca seleccionada ya no existe. Eleg\u00ed una marca registrada." });
  }
  const id = providedId || (await nextNumericId("products"));
  const primaryCategoryId = categoryIds[0];
  const primaryCategoryName = categoryNames[0];
  const sku = toStringValue(record.sku) || existing?.sku || generateSku(id);
  const name = toStringValue(record.name);
  const detail = toStringValue(record.detail);
  const presentation = toStringValue(record.presentation) || existing?.presentation || "";
  const active =
    record.active == null || record.active === ""
      ? String(existing?.status ?? "").toLowerCase() !== "inactive"
      : toBoolean(record.active);
  const status = active ? "published" : "inactive";
  const soldOut =
    record.soldOut == null || record.soldOut === ""
      ? existing?.sold_out ?? false
      : toBoolean(record.soldOut);
  const image = resolveFileValue(record.image, existing?.image ?? null);
  const featuredPriority =
    record.featuredPriority == null || record.featuredPriority === ""
      ? existing?.featured_priority ?? null
      : toNumber(record.featuredPriority);
  const stock = record.stock == null || record.stock === "" ? existing?.stock ?? null : toNumber(record.stock);
  const viewsCount =
    record.viewsCount == null || record.viewsCount === "" ? existing?.views_count ?? 0 : toNumber(record.viewsCount);
  const salesCount =
    record.salesCount == null || record.salesCount === "" ? existing?.sales_count ?? 0 : toNumber(record.salesCount);
  const description = toStringValue(record.description) || existing?.description || null;
  const sourceSection = toStringValue(record.sourceSection) || existing?.source_section || null;
  const existingTemplateRowMap = parseTemplateRowMap(existing?.template_row_map);
  const hasTemplateRowMap = Object.prototype.hasOwnProperty.call(record, "templateRowMap");
  const templateRowMap = hasTemplateRowMap ? parseTemplateRowMap(record.templateRowMap) : existingTemplateRowMap;
  const finalTemplateRowMap = hasTemplateRowMap ? templateRowMap : existingTemplateRowMap;

  await postgresPool!.query(
    `
      insert into products (
        id, sku, name, detail, presentation, category_id, category_name, category_ids, category_names, brand,
        vegano, kosher, testeado_en_animales, public_price, member_price, image,
        status, sold_out, featured, featured_priority, stock, views_count, sales_count, description, source_section, template_row_map
      ) values (
        $1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26
      )
      on conflict (id) do update set
        sku = excluded.sku,
        name = excluded.name,
        detail = excluded.detail,
        presentation = excluded.presentation,
        category_id = excluded.category_id,
        category_name = excluded.category_name,
        category_ids = excluded.category_ids,
        category_names = excluded.category_names,
        brand = excluded.brand,
        vegano = excluded.vegano,
        kosher = excluded.kosher,
        testeado_en_animales = excluded.testeado_en_animales,
        public_price = excluded.public_price,
        member_price = excluded.member_price,
        image = excluded.image,
        status = excluded.status,
        sold_out = excluded.sold_out,
        featured = excluded.featured,
        featured_priority = excluded.featured_priority,
        stock = excluded.stock,
        views_count = excluded.views_count,
        sales_count = excluded.sales_count,
        description = excluded.description,
        source_section = excluded.source_section,
        template_row_map = excluded.template_row_map,
        updated_at = now()
    `,
    [
      id,
      sku,
      name,
      detail,
      presentation,
      primaryCategoryId,
      primaryCategoryName,
      JSON.stringify(categoryIds),
      JSON.stringify(categoryNames),
      brand,
      toBoolean(record.vegano),
      toBoolean(record.kosher),
      record.testeadoEnAnimales == null ? null : toBoolean(record.testeadoEnAnimales),
      toNumber(record.publicPrice),
      toNumber(record.memberPrice),
      image,
      status,
      soldOut,
      toBoolean(record.featured),
      featuredPriority,
      stock,
      viewsCount,
      salesCount,
      description,
      sourceSection,
      JSON.stringify(finalTemplateRowMap),
    ],
  );
}

export async function setProductSoldOut(productId: number, soldOut: boolean) {
  await requireAdminViewer();
  if (!Number.isInteger(productId) || productId <= 0 || typeof soldOut !== "boolean") {
    throw new Error("Producto inválido.");
  }
  await ensureDatabase();

  const result = await postgresPool!.query<{ id: number; status: string; sold_out: boolean }>(
    `update products set sold_out = $1, updated_at = now() where id = $2 and deleted_at is null returning id, status, sold_out`,
    [soldOut, productId],
  );
  const product = result.rows[0];
  if (!product) throw new Error("El producto ya no existe.");
  refreshAdminViews();
  return { id: product.id, status: product.status, soldOut: product.sold_out };
}

export async function setProductActive(productId: number, active: boolean) {
  await requireAdminViewer();
  if (!Number.isInteger(productId) || productId <= 0 || typeof active !== "boolean") {
    throw new Error("Producto inválido.");
  }
  await ensureDatabase();
  const result = await postgresPool!.query<{ id: number; status: string; sold_out: boolean }>(
    `update products set status = $1, updated_at = now() where id = $2 and deleted_at is null returning id, status, sold_out`,
    [active ? "published" : "inactive", productId],
  );
  const product = result.rows[0];
  if (!product) throw new Error("El producto ya no existe.");
  refreshAdminViews();
  return { id: product.id, status: product.status, soldOut: product.sold_out };
}

async function saveBrand(record: PayloadRecord) {
  const name = toStringValue(record.name);
  const code = toStringValue(record.code) || slugify(name);
  const id = await resolveTextId("brands", toStringValue(record.id), [toStringValue(record.id), code, name]);
  const existingResult = await postgresPool!.query<{ featured: boolean | null; active: boolean | null }>(
    "select featured, active from brands where id = $1 limit 1",
    [id],
  );
  const existing = existingResult.rows[0];
  const featured =
    record.featured == null || record.featured === ""
      ? existing?.featured ?? false
      : toBoolean(record.featured);
  const active =
    record.active == null || record.active === ""
      ? existing?.active ?? true
      : toBoolean(record.active);
  await postgresPool!.query(
    `
      insert into brands (id, code, name, image, featured, active)
      values ($1, $2, $3, $4, $5, $6)
      on conflict (id) do update set
        code = excluded.code,
        name = excluded.name,
        image = excluded.image,
        featured = excluded.featured,
        active = excluded.active
    `, 
    [id, code || id, name, toStringValue(record.image) || null, featured, active],
  );
}

async function saveCategory(record: PayloadRecord) {
  const id = record.id ? toNumber(record.id) : await nextNumericId("categories");
  const name = toStringValue(record.name);
  const slug = toStringValue(record.slug) || slugify(name);
  const icon = toStringValue(record.icon) || resolveCategoryIconKey(name);
  const homeMenu =
    record.homeMenu == null || record.homeMenu === "" ? true : toBoolean(record.homeMenu);

  await postgresPool!.query(
    `
      insert into categories (id, name, slug, visible, home_menu, icon)
      values ($1, $2, $3, $4, $5, $6)
      on conflict (id) do update set
        name = excluded.name,
        slug = excluded.slug,
        visible = excluded.visible,
        home_menu = excluded.home_menu,
        icon = excluded.icon
    `,
    [id, name, slug, toBoolean(record.visible), homeMenu, icon],
  );
}

type AuthAdminUser = {
  id: string;
  email?: string | null;
};

async function findAuthUserByEmail(email: string) {
  const supabase = createSupabaseServiceClient();
  let page = 1;

  while (page <= 10) {
    const { data, error } = await supabase.auth.admin.listUsers({
      page,
      perPage: 1000,
    });

    if (error) {
      throw error;
    }

    const found = data.users.find((user) => String(user.email ?? "").toLowerCase() === email.toLowerCase());
    if (found) {
      return found as AuthAdminUser;
    }

    if (data.users.length < 1000) {
      return null;
    }

    page += 1;
  }

  return null;
}

async function upsertAuthUser(email: string, password: string, existingAuthUserId?: string | null) {
  const supabase = createSupabaseServiceClient();
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedPassword = password.trim();
  let authUserId = existingAuthUserId ?? null;

  if (!authUserId) {
    const existingAuthUser = await findAuthUserByEmail(normalizedEmail);
    authUserId = existingAuthUser?.id ?? null;
  }

  if (!authUserId) {
    if (!normalizedPassword) {
      throw new Error("La contraseña es obligatoria para crear un usuario.");
    }

    const { data, error } = await supabase.auth.admin.createUser({
      email: normalizedEmail,
      password: normalizedPassword,
      email_confirm: true,
    });

    if (error || !data.user) {
      throw new Error(error?.message || "No se pudo crear el usuario de acceso.");
    }

    return data.user.id;
  }

  const updatePayload: { email?: string; password?: string; email_confirm?: boolean } = {
    email: normalizedEmail,
    email_confirm: true,
  };

  if (normalizedPassword) {
    updatePayload.password = normalizedPassword;
  }

  const { data, error } = await supabase.auth.admin.updateUserById(authUserId, updatePayload);

  if (error || !data.user) {
    throw new Error(error?.message || "No se pudo actualizar el usuario de acceso.");
  }

  return data.user.id;
}

async function saveUser(record: PayloadRecord) {
  const isNewUser = !toStringValue(record.id);
  const missingFields = [
    ["name", "Nombre"],
    ["email", "Correo electr\u00f3nico"],
    ["role", "Rol"],
    ...(isNewUser ? [["password", "Contrase\u00f1a"]] : []),
  ].filter(([key]) => !toStringValue(record[key]));

  if (missingFields.length > 0) {
    throw new Error(`Complet\u00e1 los campos obligatorios: ${missingFields.map(([, label]) => label).join(", ")}.`);
  }

  const id = record.id ? toNumber(record.id) : await nextNumericId("users");
  const existingResult = await postgresPool!.query<{
    auth_user_id: string | null;
    email: string;
  }>("select auth_user_id, email from users where id = $1 limit 1", [id]);
  const existing = existingResult.rows[0];
  const rawRole = toStringValue(record.role);
  const normalizedRole = (() => {
    const value = rawRole.toLowerCase();
    if (value === "admin" || value === "administrador") {
      return "Administrador";
    }
    if (value === "customer" || value === "client" || value === "cliente") {
      return "Cliente";
    }
    return rawRole || "Cliente";
  })();
  const password = toStringValue(record.password);
  const authUserId = await upsertAuthUser(toStringValue(record.email), password, existing?.auth_user_id);

  await postgresPool!.query(
    `
      insert into users (id, auth_user_id, name, email, role, can_see_prices, active)
      values ($1, $2, $3, $4, $5, $6, $7)
      on conflict (id) do update set
        auth_user_id = excluded.auth_user_id,
        name = excluded.name,
        email = excluded.email,
        role = excluded.role,
        can_see_prices = excluded.can_see_prices,
        active = excluded.active
    `,
    [
      id,
      authUserId,
      toStringValue(record.name),
      toStringValue(record.email),
      normalizedRole,
      toBoolean(record.canSeePrices),
      toBoolean(record.active),
    ],
  );
}

async function saveHeroSlide(record: PayloadRecord) {
  const imageAction = toStringValue(record.imageAction) || "url";
  if (imageAction !== "url" && imageAction !== "product") {
    throw new Error("La acci\u00f3n de la imagen no es v\u00e1lida.");
  }
  const imageLink = imageAction === "url" ? toStringValue(record.imageLink) : "";
  if (imageLink && !resolveHeroImageHref(imageLink)) {
    throw new Error(HERO_IMAGE_LINK_ERROR);
  }
  let imageProductId: number | null = null;
  if (imageAction === "product") {
    imageProductId = Number(record.imageProductId);
    if (!Number.isSafeInteger(imageProductId) || imageProductId <= 0 || imageProductId > 2147483647) {
      throw new Error("Seleccion\u00e1 un producto para la imagen.");
    }
    const product = await postgresPool!.query(
      "select id from products where id = $1 and status = 'published' and deleted_at is null and coalesce(sold_out, false) = false",
      [imageProductId],
    );
    if (product.rows.length === 0) {
      throw new Error("El producto no est\u00e1 disponible: puede estar inactivo, agotado o eliminado.");
    }
  }
  const id = record.id ? toNumber(record.id) : await nextNumericId("hero_slides");
  await postgresPool!.query(
    `
      insert into hero_slides (
        id, order_index, title, subtitle, badge, image, image_mobile, link, image_link, active, home_spotlight, image_action, image_product_id
      ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      on conflict (id) do update set
        order_index = excluded.order_index,
        title = excluded.title,
        subtitle = excluded.subtitle,
        badge = excluded.badge,
        image = excluded.image,
        image_mobile = excluded.image_mobile,
        link = excluded.link,
        image_link = excluded.image_link,
        active = excluded.active,
        home_spotlight = excluded.home_spotlight,
        image_action = excluded.image_action,
        image_product_id = excluded.image_product_id
    `,
    [
      id,
      toNumber(record.order),
      toStringValue(record.title),
      toStringValue(record.subtitle),
      toStringValue(record.badge),
      toStringValue(record.image),
      toStringValue(record.imageMobile) || null,
      toStringValue(record.link),
      imageLink || null,
      toBoolean(record.active),
      record.homeSpotlight == null || record.homeSpotlight === "" ? null : toBoolean(record.homeSpotlight),
      imageAction,
      imageProductId,
    ],
  );
}

async function saveBanner(record: PayloadRecord) {
  const id = record.id ? toNumber(record.id) : await nextNumericId("banners");
  await postgresPool!.query(
    `
      insert into banners (id, text, order_index, active)
      values ($1, $2, $3, $4)
      on conflict (id) do update set
        text = excluded.text,
        order_index = excluded.order_index,
        active = excluded.active
    `,
    [id, toStringValue(record.text), toNumber(record.order), toBoolean(record.active)],
  );
}

function parsePackItems(value: unknown): PackItemDraft[] {
  if (typeof value !== "string" || !value.trim()) {
    return [];
  }

  try {
    const parsed = JSON.parse(value) as unknown[];

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .map((item, index) => {
        if (!item || typeof item !== "object") {
          return null;
        }

        const candidate = item as Record<string, unknown>;
        const productId = toNumber(candidate.productId);
        const quantity = Math.max(1, toNumber(candidate.quantity) || 1);
        const order = Math.max(1, toNumber(candidate.order) || index + 1);

        if (!productId) {
          return null;
        }

        return { productId, quantity, order };
      })
      .filter((item): item is PackItemDraft => Boolean(item))
      .sort((left, right) => left.order - right.order);
  } catch {
    return [];
  }
}

async function savePack(record: PayloadRecord) {
  const id = record.id ? toNumber(record.id) : await nextNumericId("promotion_packs");
  const title = toStringValue(record.title);
  const apodo = toStringValue(record.apodo) || slugify(title);
  const items = parsePackItems(record.items_json);
  const image = toStringValue(record.image) || null;

  adminLog("pack:save-start", {
    id,
    title,
    apodo,
    itemsCount: items.length,
    hasImageUrl: Boolean(image),
  });

  if (!title) {
    throw new Error("El pack necesita un título.");
  }

  if (toNumber(record.publicPrice) <= 0) {
    throw new Error("El pack necesita un precio final válido.");
  }

  if (items.length === 0) {
    throw new Error("El pack debe incluir al menos un producto.");
  }

  if (!image) {
    throw new Error("La promoción necesita una imagen.");
  }

  const runTransaction = async (client: PoolClient) => {
    adminLog("pack:transaction-begin", { id, title, apodo, itemsCount: items.length });
    await client.query("begin");

    try {
      adminLog("pack:upsert-pack", { id, title, apodo, imageType: image.startsWith("data:") ? "data-url" : "path" });
      await client.query(
        `
          insert into promotion_packs (
            id, apodo, title, description, category, public_price, image, active, featured, order_index
          ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
          on conflict (id) do update set
            apodo = excluded.apodo,
            title = excluded.title,
            description = excluded.description,
            category = excluded.category,
            public_price = excluded.public_price,
            image = excluded.image,
            active = excluded.active,
            featured = excluded.featured,
            order_index = excluded.order_index,
            updated_at = now()
        `,
        [
          id,
          apodo,
          title,
          toStringValue(record.description),
          toStringValue(record.category),
          toNumber(record.publicPrice),
          image,
          toBoolean(record.active),
          toBoolean(record.featured),
          toNumber(record.order),
        ],
      );

      await client.query("delete from promotion_pack_items where pack_id = $1", [id]);
      adminLog("pack:cleared-items", { id });

      for (const item of items) {
        adminLog("pack:insert-item", {
          id,
          productId: item.productId,
          quantity: item.quantity,
          order: item.order,
        });
        await client.query(
          `
            insert into promotion_pack_items (pack_id, product_id, quantity, order_index)
            values ($1, $2, $3, $4)
          `,
          [id, item.productId, item.quantity, item.order],
        );
      }

      await client.query("commit");
      adminLog("pack:transaction-commit", { id, title, apodo, itemsCount: items.length });
    } catch (error) {
      adminLog("pack:transaction-error", {
        id,
        title,
        apodo,
        error: error instanceof Error ? error.message : String(error),
      });
      try {
        await client.query("rollback");
      } catch {
        // Si la conexión ya se cerró, dejamos que el error original suba.
      }

      throw error;
    }
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    adminLog("pack:connect-attempt", { id, attempt: attempt + 1 });
    const client = await postgresPool!.connect();

    try {
      await runTransaction(client);
      return;
    } catch (error) {
      adminLog("pack:attempt-failed", {
        id,
        attempt: attempt + 1,
        error: error instanceof Error ? error.message : String(error),
      });
      if (!isTransientConnectionError(error) || attempt === 1) {
        throw error;
      }

      await postgresPool!.end().catch(() => undefined);
      adminLog("pack:pool-reset-after-transient-error", { id, attempt: attempt + 1 });
      continue;
    } finally {
      client.release();
    }
  }
}

async function saveSearchScope(record: PayloadRecord) {
  const id = await resolveTextId("header_search_scopes", toStringValue(record.id), [toStringValue(record.label), toStringValue(record.href)]);
  await postgresPool!.query(
    `
      insert into header_search_scopes (id, label, href, sort_order)
      values ($1, $2, $3, $4)
      on conflict (id) do update set
        label = excluded.label,
        href = excluded.href,
        sort_order = excluded.sort_order
    `,
    [id, toStringValue(record.label), toStringValue(record.href), toNumber(record.sort_order)],
  );
}

async function saveHeaderSection(record: PayloadRecord) {
  const id = await resolveTextId("header_sections", toStringValue(record.id), [toStringValue(record.label), toStringValue(record.href)]);
  await postgresPool!.query(
    `
      insert into header_sections (id, label, icon, href, sort_order)
      values ($1, $2, $3, $4, $5)
      on conflict (id) do update set
        label = excluded.label,
        icon = excluded.icon,
        href = excluded.href,
        sort_order = excluded.sort_order
    `,
    [id, toStringValue(record.label), toStringValue(record.icon), toStringValue(record.href), toNumber(record.sort_order)],
  );
}

async function saveHeaderGroup(record: PayloadRecord) {
  const id = await resolveTextId("header_groups", toStringValue(record.id), [toStringValue(record.section_id), toStringValue(record.label)]);
  await postgresPool!.query(
    `
      insert into header_groups (id, section_id, label, href, sort_order)
      values ($1, $2, $3, $4, $5)
      on conflict (id) do update set
        section_id = excluded.section_id,
        label = excluded.label,
        href = excluded.href,
        sort_order = excluded.sort_order
    `,
    [
      id,
      toStringValue(record.section_id),
      toStringValue(record.label),
      toStringValue(record.href),
      toNumber(record.sort_order),
    ],
  );
}

async function saveHeaderGroupItem(record: PayloadRecord) {
  const id = await resolveTextId("header_group_items", toStringValue(record.id), [toStringValue(record.group_id), toStringValue(record.label)]);
  await postgresPool!.query(
    `
      insert into header_group_items (id, group_id, label, href, sort_order)
      values ($1, $2, $3, $4, $5)
      on conflict (id) do update set
        group_id = excluded.group_id,
        label = excluded.label,
        href = excluded.href,
        sort_order = excluded.sort_order
    `,
    [id, toStringValue(record.group_id), toStringValue(record.label), toStringValue(record.href), toNumber(record.sort_order)],
  );
}

async function saveMeta(record: PayloadRecord) {
  const existingResult = await postgresPool!.query<{
    session_role: string | null;
    view_mode: string | null;
    active_admin_panel: string | null;
    panel_search_query: string | null;
    active_modal_action: string | null;
    ping: boolean | null;
    next_ids: unknown;
    order_notification_email: string | null;
  }>(
    "select session_role, view_mode, active_admin_panel, panel_search_query, active_modal_action, ping, next_ids, order_notification_email from site_content_meta where id = 1 limit 1",
  );
  const existing = existingResult.rows[0];
  const sessionRole = toStringValue(record.session_role) || existing?.session_role || null;
  const viewMode = toStringValue(record.view_mode) || existing?.view_mode || null;
  const activeAdminPanel = toStringValue(record.active_admin_panel) || existing?.active_admin_panel || null;
  const panelSearchQuery = toStringValue(record.panel_search_query) || existing?.panel_search_query || null;
  const activeModalAction = toStringValue(record.active_modal_action) || existing?.active_modal_action || null;
  const ping = record.ping == null || record.ping === "" ? Boolean(existing?.ping) : toBoolean(record.ping);
  const nextIds = toStringValue(record.next_ids) || JSON.stringify(existing?.next_ids ?? {}) || "{}";
  const orderNotificationEmail = toStringValue(record.order_notification_email) || existing?.order_notification_email || null;

  await postgresPool!.query(
    `
      insert into site_content_meta (
        id, session_role, view_mode, active_admin_panel, panel_search_query,
        active_modal_action, ping, next_ids, order_notification_email
      ) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
      on conflict (id) do update set
        session_role = excluded.session_role,
        view_mode = excluded.view_mode,
        active_admin_panel = excluded.active_admin_panel,
        panel_search_query = excluded.panel_search_query,
        active_modal_action = excluded.active_modal_action,
        ping = excluded.ping,
        next_ids = excluded.next_ids,
        order_notification_email = excluded.order_notification_email,
        updated_at = now()
    `,
    [
      1,
      sessionRole,
      viewMode,
      activeAdminPanel,
      panelSearchQuery,
      activeModalAction,
      ping,
      nextIds,
      orderNotificationEmail,
    ],
  );
}

async function saveRow(table: AdminTableKey, record: PayloadRecord) {
  switch (table) {
    case "products":
      return saveProduct(record);
    case "brands":
      return saveBrand(record);
    case "categories":
      return saveCategory(record);
    case "users":
      return saveUser(record);
    case "hero_slides":
      return saveHeroSlide(record);
    case "banners":
      return saveBanner(record);
    case "packs":
      return savePack(record);
    case "header_search_scopes":
      return saveSearchScope(record);
    case "header_sections":
      return saveHeaderSection(record);
    case "header_groups":
      return saveHeaderGroup(record);
    case "header_group_items":
      return saveHeaderGroupItem(record);
    case "site_content_meta":
      return saveMeta(record);
    default:
      throw new Error(`Tabla no soportada: ${table satisfies never}`);
  }
}

async function deleteRow(table: AdminTableKey, id: string) {
  switch (table) {
    case "products":
      await ensureProductIdSequence(postgresPool!);
      await postgresPool!.query("delete from products where id = $1", [toNumber(id)]);
      return;
    case "brands":
      await postgresPool!.query("delete from brands where id = $1", [toStringValue(id)]);
      return;
    case "categories":
      await postgresPool!.query("delete from categories where id = $1", [toNumber(id)]);
      return;
    case "users":
      {
        const userResult = await postgresPool!.query<{ auth_user_id: string | null }>(
          "select auth_user_id from users where id = $1 limit 1",
          [toNumber(id)],
        );
        const authUserId = userResult.rows[0]?.auth_user_id;

        if (authUserId) {
          const supabase = createSupabaseServiceClient();
          const { error } = await supabase.auth.admin.deleteUser(authUserId);

          if (error) {
            throw new Error(error.message || "No se pudo borrar el usuario de acceso.");
          }
        }

        await postgresPool!.query("delete from users where id = $1", [toNumber(id)]);
      }
      return;
    case "hero_slides":
      await postgresPool!.query("delete from hero_slides where id = $1", [toNumber(id)]);
      return;
    case "banners":
      await postgresPool!.query("delete from banners where id = $1", [toNumber(id)]);
      return;
    case "packs":
      await postgresPool!.query("delete from promotion_packs where id = $1", [toNumber(id)]);
      return;
    case "header_search_scopes":
      await postgresPool!.query("delete from header_search_scopes where id = $1", [toStringValue(id)]);
      return;
    case "header_sections":
      await postgresPool!.query("delete from header_sections where id = $1", [toStringValue(id)]);
      return;
    case "header_groups":
      await postgresPool!.query("delete from header_groups where id = $1", [toStringValue(id)]);
      return;
    case "header_group_items":
      await postgresPool!.query("delete from header_group_items where id = $1", [toStringValue(id)]);
      return;
    case "site_content_meta":
      await postgresPool!.query("delete from site_content_meta where id = 1");
      return;
    default:
      throw new Error(`Tabla no soportada: ${table satisfies never}`);
  }
}

function getIdsPayload(formData: FormData) {
  const raw = formData.get("ids_json");

  if (typeof raw !== "string" || !raw.trim()) {
    return [] as string[];
  }

  try {
    const parsed = JSON.parse(raw) as unknown;

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.map((item) => String(item)).filter(Boolean);
  } catch {
    return [];
  }
}

function refreshAdminViews() {
  revalidatePath("/admin");
  if (enabled(process.env.MAINTENANCE_MODE) && enabled(process.env.MAINTENANCE_ADMIN_ENABLED)) {
    revalidatePath(maintenanceAdminPath());
    revalidatePath("/maintenance-admin");
  }
  revalidatePath("/");
  revalidatePath("/galeria");
  revalidatePath("/busqueda");
  revalidatePath("/carrito");
  revalidatePath("/producto/[sku]", "page");
}

export async function saveAdminRecord(formData: FormData): Promise<ProductSaveResult | void> {
  await requireAdminViewer();

  const table = String(formData.get("table") || "") as AdminTableKey;
  const payload = getJsonPayload(formData);

  if (!table) {
    throw new Error("Falta la tabla.");
  }

  if (table === "products") {
    const errors = getProductFieldErrors(payload);
    if (Object.keys(errors).length > 0) return { ok: false, errors };
    try {
      await ensureDatabase();
      await saveProduct(payload);
    } catch (error) {
      if (error instanceof ProductValidationError) return { ok: false, errors: error.errors, message: error.message };
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code === "23503") return { ok: false, errors: { categoryIds: "Una categor\u00eda dej\u00f3 de estar disponible. Actualiz\u00e1 la selecci\u00f3n." } };
      if (code === "23505") return { ok: false, errors: {}, message: "Ya existe un producto con ese c\u00f3digo. Volv\u00e9 a abrir el formulario." };
      adminLog("save-product-failed", { code: typeof code === "string" ? code : "unknown" });
      return { ok: false, errors: {}, message: "No se pudo guardar el producto. Tus datos siguen en el formulario; intent\u00e1 nuevamente." };
    }
    refreshAdminViews();
    return { ok: true };
  }

  await ensureDatabase();
  try {
    await saveRow(table, payload);
  } catch (error) {
    if (table === "users") {
      return {
        ok: false,
        errors: {},
        message: error instanceof Error
          ? error.message
          : "No se pudo guardar el usuario. Revisá los campos e intentá nuevamente.",
      };
    }
    throw error;
  }
  refreshAdminViews();
}

export async function saveProductImage(productId: number, image: string | null, previousImage?: string | null) {
  await requireAdminViewer();
  await ensureDatabase();

  if (!Number.isInteger(productId) || productId <= 0) {
    throw new Error("Producto inválido.");
  }

  await postgresPool!.query(
    `update products set image = $1, updated_at = now() where id = $2 and deleted_at is null`,
    [image, productId],
  );

  if (previousImage && previousImage !== image) {
    try {
      await deleteStoredImage(previousImage, adminLog);
    } catch (error) {
      adminLog("delete-old-image-failed", {
        productId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  refreshAdminViews();
}

export async function deleteAdminRecord(formData: FormData) {
  await requireAdminViewer();
  await ensureDatabase();

  const table = String(formData.get("table") || "") as AdminTableKey;
  const id = String(formData.get("id") || "");

  if (!table || !id) {
    throw new Error("Falta la tabla o el id.");
  }

  await deleteRow(table, id);
  refreshAdminViews();
}

export async function deleteAdminRecords(formData: FormData) {
  await requireAdminViewer();
  await ensureDatabase();

  const table = String(formData.get("table") || "") as AdminTableKey;
  const ids = getIdsPayload(formData);

  if (!table || ids.length === 0) {
    throw new Error("Falta la tabla o los ids.");
  }

  for (const id of ids) {
    await deleteRow(table, id);
  }

  refreshAdminViews();
}



