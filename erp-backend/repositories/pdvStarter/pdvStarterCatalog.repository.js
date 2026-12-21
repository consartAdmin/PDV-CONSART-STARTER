// ╔════════════════════════════════════════════════════════════════════╗
// ║ pdvStarterCatalog.repository.js — Catálogo para o caixa (offline)   ║
// ╚════════════════════════════════════════════════════════════════════╝

import pool from '../../config/db.js';
import { SINGLE_PRICE_ID } from '../productsPrices/productsPrices.single.js';
import { getPriceTablesInfo, loadProductPrices } from './pdvStarterPrices.repository.js';

/*
 * O caixa baixa o catálogo inteiro em páginas e guarda no PC, para vender
 * sem internet. Preço = tabela de preço única (SINGLE_PRICE_ID), como no
 * app mobile de produtos. Com várias tabelas de preço, cada produto leva também
 * `prices` ({ price_id: preço }) e a resposta leva `price_tables`: o caixa usa
 * a tabela do cliente escolhido na venda. Unidade com tabela vinculada
 * (barcodes[].price_id) usa o preço dessa tabela, seja qual for o cliente.
 */
export async function listCatalog({ limit = 2000, offset = 0 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 2000, 1), 5000);
  const off = Math.max(Number(offset) || 0, 0);

  const { rows } = await pool.query(
    `
    SELECT
      p.product_code,
      p.description,
      COALESCE(pp.sale_price, 0)::float AS sale_price,
      COALESCE(ps.stock_qty, 0)::float AS stock_qty,
      COALESCE(bc.barcodes, '[]'::json) AS barcodes,
      img.image_url
    FROM public.products p
    LEFT JOIN public."productsPrices" pp
      ON pp.product_code = p.product_code
     AND pp.price_id = $1
    LEFT JOIN public."productsStock" ps
      ON ps.product_stock_id = p.product_stock_id
    LEFT JOIN LATERAL (
      SELECT json_agg(json_build_object(
               'barcode', b.barcode,
               'unit', COALESCE(b.unit, 'UN'),
               'factor', COALESCE(b.fator, 1),
               'standard', COALESCE(b.standard, false),
               -- Tabela de preço vinculada à unidade (Produtos > Unidades); null = regra normal
               'price_id', NULLIF(to_jsonb(b)->>'price_id', '')::int
             ) ORDER BY b.standard DESC NULLS LAST, b.barcode_id) AS barcodes
        FROM public."productsBarCode" b
       WHERE b.product_code = p.product_code
         AND COALESCE(b.is_active, true) = true
    ) bc ON true
    LEFT JOIN LATERAL (
      SELECT i.image_url
        FROM public."productsImages" i
       WHERE i.product_code = p.product_code
         AND COALESCE(i.is_active, true) = true
         AND COALESCE(i.image_url, '') <> ''
       ORDER BY i.is_primary DESC NULLS LAST, i.position ASC NULLS LAST, i.product_image_id ASC
       LIMIT 1
    ) img ON true
    WHERE COALESCE(p.is_active, true) = true
    ORDER BY p.product_code
    LIMIT $2 OFFSET $3
    `,
    [SINGLE_PRICE_ID, lim, off],
  );

  const { rows: countRows } = await pool.query(
    `SELECT COUNT(*)::int AS total FROM public.products WHERE COALESCE(is_active, true) = true`,
  );

  const codes = rows.map((r) => r.product_code);
  const [grades, prices, priceInfo] = await Promise.all([loadGrades(codes), loadProductPrices(codes), getPriceTablesInfo()]);

  return {
    items: rows.map((r) => ({
      ...r,
      unit: r.barcodes?.find((b) => b.standard)?.unit || r.barcodes?.[0]?.unit || 'UN',
      grades: grades.get(String(r.product_code).trim()) || [],
      ...(priceInfo.enabled ? { prices: prices.get(String(r.product_code)) || {} } : {}),
    })),
    price_tables: priceInfo.enabled ? priceInfo.tables : [],
    default_price_id: priceInfo.default_price_id,
    total: countRows[0]?.total ?? rows.length,
    limit: lim,
    offset: off,
  };
}

/*
 * Grades ativas de cada produto (productsGrades → grades). O caixa pede a grade
 * ao vender um produto que tem grade. Estoque da grade = saldo livre dos lotes
 * dela (no modo simples não há estoque por grade: fica null).
 */
async function queryGrades(codes, withLots) {
  const lots = withLots
    ? `LEFT JOIN LATERAL (
          SELECT SUM(GREATEST(l.qty_on_hand - l.qty_reserved, 0)) AS qty
            FROM public."productsStockLots" l
           WHERE l.product_grade_id = pg.product_grade_id
             AND (to_jsonb(l)->>'blocked_at') IS NULL
        ) lt ON true`
    : 'LEFT JOIN LATERAL (SELECT NULL::numeric AS qty) lt ON true';
  const { rows } = await pool.query(
    `
      SELECT TRIM(p.product_code) AS product_code,
             pg.product_grade_id,
             pg.grade_id,
             g.grade,
             g.description,
             lt.qty::float AS stock_qty
        FROM public.products p
        -- productsGrades.product_id guarda o id interno do produto (products.product_id);
        -- registros antigos podem ter o SKU. Aceita os dois, como o getBySku das grades.
        JOIN public."productsGrades" pg
          ON TRIM(pg.product_id) = TRIM(p.product_id::text)
          OR TRIM(pg.product_id) = TRIM(p.product_code)
        JOIN public.grades g ON g.grade_id = pg.grade_id
        ${lots}
       WHERE TRIM(p.product_code) = ANY($1::text[])
         AND COALESCE(pg.is_active, true) = true
       ORDER BY p.product_code, g.grade, pg.product_grade_id
      `,
    [codes],
  );
  return rows;
}

async function loadGrades(productCodes) {
  const out = new Map();
  const codes = [...new Set(productCodes.map((c) => String(c || '').trim()).filter(Boolean))];
  if (!codes.length) return out;

  try {
    const rows = await queryGrades(codes, true).catch(() => queryGrades(codes, false));
    for (const r of rows) {
      const list = out.get(r.product_code) || [];
      if (list.some((g) => g.grade_id === r.grade_id)) continue; // mesma grade gravada pelo id e pelo SKU
      list.push({
        product_grade_id: r.product_grade_id,
        grade_id: r.grade_id,
        grade: r.grade,
        description: r.description,
        stock_qty: r.stock_qty,
      });
      out.set(r.product_code, list);
    }
  } catch (error) {
    // Banco sem tabelas de grade/lote: o caixa vende sem pedir grade
    console.warn('[pdvStarterCatalog] Grades não carregadas:', error.message);
  }
  return out;
}
