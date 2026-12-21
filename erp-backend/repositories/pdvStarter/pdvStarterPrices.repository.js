// ╔════════════════════════════════════════════════════════════════════╗
// ║ pdvStarterPrices.repository.js — Tabelas de preço para o caixa      ║
// ║ Tabelas: public.prices, public."productsPrices",                    ║
// ║          public."customerPriceTables" (cliente → tabela)            ║
// ╚════════════════════════════════════════════════════════════════════╝

import pool from '../../config/db.js';
import { SINGLE_PRICE_ID } from '../productsPrices/productsPrices.single.js';
import { resolveProductsPricesMode } from '../productsPrices/productsPrices.manager.js';

/*
 * O caixa vende offline, então recebe no catálogo o preço de cada produto em
 * todas as tabelas ativas. Ao escolher o cliente (F5 ou Salvar venda), usa a
 * tabela vinculada a ele no cadastro (customerPriceTables). Produto que não
 * está na tabela do cliente fica com o preço padrão (SINGLE_PRICE_ID).
 * Em PRODUCT_PRICE_MODE = SINGLE o ERP só tem um preço: nada disso é enviado.
 */

const CACHE_MS = 60_000;
let cache = { at: 0, value: null };

async function tableExists(name) {
  const { rows } = await pool.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1`,
    [name],
  );
  return rows.length > 0;
}

/** { enabled, default_price_id, tables: [{ price_id, name }] } — com cache curto. */
export async function getPriceTablesInfo() {
  if (cache.value && Date.now() - cache.at < CACHE_MS) return cache.value;
  let value = { enabled: false, default_price_id: SINGLE_PRICE_ID, tables: [] };
  try {
    const mode = await resolveProductsPricesMode().catch(() => ({ isMultiple: true }));
    if (mode?.isMultiple !== false && (await tableExists('prices'))) {
      const { rows } = await pool.query(
        `SELECT price_id, name FROM public.prices WHERE active = true ORDER BY price_id`,
      );
      const tables = rows.map((r) => ({ price_id: Number(r.price_id), name: String(r.name || `Tabela ${r.price_id}`).trim() }));
      value = {
        enabled: tables.some((t) => t.price_id !== SINGLE_PRICE_ID),
        default_price_id: SINGLE_PRICE_ID,
        tables,
      };
    }
  } catch (error) {
    console.warn('[pdvStarterPrices] Tabelas de preço não carregadas:', error.message);
  }
  cache = { at: Date.now(), value };
  return value;
}

/** Map product_code → { [price_id]: sale_price } das tabelas ativas além da padrão. */
export async function loadProductPrices(productCodes) {
  const out = new Map();
  const codes = [...new Set(productCodes.map((c) => String(c ?? '')).filter(Boolean))];
  if (!codes.length) return out;
  const info = await getPriceTablesInfo();
  if (!info.enabled) return out;

  try {
    const { rows } = await pool.query(
      `SELECT pp.product_code, pp.price_id, pp.sale_price::float AS sale_price
         FROM public."productsPrices" pp
         JOIN public.prices pr ON pr.price_id = pp.price_id AND pr.active = true
        WHERE pp.product_code = ANY($1::text[])
          AND pp.price_id <> $2
          AND COALESCE(pp.sale_price, 0) > 0`,
      [codes, info.default_price_id],
    );
    for (const r of rows) {
      const code = String(r.product_code);
      const map = out.get(code) || {};
      map[String(r.price_id)] = Number(r.sale_price);
      out.set(code, map);
    }
  } catch (error) {
    console.warn('[pdvStarterPrices] Preços por tabela não carregados:', error.message);
  }
  return out;
}

/** Map customer id (texto) → { price_id, price_table_name } do cadastro do cliente. */
export async function loadCustomerPriceTables(customerIds) {
  const out = new Map();
  const ids = [...new Set(customerIds.map((c) => String(c ?? '').trim()).filter(Boolean))];
  if (!ids.length) return out;
  const info = await getPriceTablesInfo();
  if (!info.enabled) return out;

  try {
    if (!(await tableExists('customerPriceTables'))) return out;
    const { rows } = await pool.query(
      `SELECT cpt.customer_id::text AS customer_id, cpt.price_id, p.name
         FROM public."customerPriceTables" cpt
         JOIN public.prices p ON p.price_id = cpt.price_id AND p.active = true
        WHERE cpt.customer_id::text = ANY($1::text[])`,
      [ids],
    );
    for (const r of rows) {
      out.set(String(r.customer_id), { price_id: Number(r.price_id), price_table_name: String(r.name || '').trim() || `Tabela ${r.price_id}` });
    }
  } catch (error) {
    console.warn('[pdvStarterPrices] Tabela de preço dos clientes não carregada:', error.message);
  }
  return out;
}
