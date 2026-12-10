// ╔════════════════════════════════════════════════════════════════════╗
// ║ pdvStarterSavedSales.repository.js — Vendas salvas do caixa no ERP  ║
// ║ (produtos retirados na conta; NFC-e só no fechamento do mês)        ║
// ╚════════════════════════════════════════════════════════════════════╝

import pool from '../../config/db.js';
import { TB_SAVED_SALES } from './pdvStarter.constants.js';

/*
 * O caixa guarda as vendas salvas no PC e, a cada vez que salva, conclui ou exclui
 * uma, envia a versão atual para cá (PUT /api/pdv/vendas-salvas/:id). Assim o ERP
 * vê todas as contas abertas na tela "Controle do PDV", mesmo sem link enviado.
 * Uma linha por venda salva (parked_id), sempre com a última versão.
 */
export const SAVED_STATUS = Object.freeze(['ABERTA', 'CONCLUIDA', 'EXCLUIDA']);

let ready;
export function ensureSavedSalesTable() {
  if (!ready) {
    ready = pool.query(`
      CREATE TABLE IF NOT EXISTS ${TB_SAVED_SALES} (
        parked_id      VARCHAR(64) PRIMARY KEY,
        terminal       VARCHAR(40),
        label          TEXT,
        notes          TEXT,
        customer_id    TEXT,
        customer_name  TEXT,
        customer_doc   VARCHAR(20),
        customer_phone TEXT,
        items_count    INTEGER,
        units          NUMERIC(14,3),
        total          NUMERIC(14,2),
        status         VARCHAR(12) NOT NULL DEFAULT 'ABERTA',
        saves_count    INTEGER,
        opened_at      TIMESTAMPTZ,
        saved_at       TIMESTAMPTZ,
        operator_name  VARCHAR(120),
        last_operator  VARCHAR(120),
        sale_uuid      VARCHAR(64),
        payload        JSONB NOT NULL,
        updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS "pdvSavedSales_status_idx" ON ${TB_SAVED_SALES} (status, saved_at DESC);
    `).catch((error) => { ready = null; throw error; });
  }
  return ready;
}

const text = (v, max) => (v == null ? null : String(v).trim().slice(0, max) || null);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const iso = (v) => { const d = v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  error.code = 'INVALID_SAVED_SALE';
  return error;
}

/** Grava a versão atual da venda salva enviada pelo caixa (upsert por parked_id). */
export async function upsertSavedSale(id, { parked, status = 'ABERTA', sale_uuid: saleUuid } = {}, user) {
  await ensureSavedSalesTable();
  const parkedId = text(id, 64);
  if (!parkedId || !/^[A-Za-z0-9-]{8,64}$/.test(parkedId)) throw badRequest('Venda salva inválida.');
  const st = String(status || 'ABERTA').toUpperCase();
  if (!SAVED_STATUS.includes(st)) throw badRequest('Situação inválida.');
  const p = parked && typeof parked === 'object' ? parked : {};
  const cart = (Array.isArray(p.cart) ? p.cart : []).slice(0, 500).map((it) => ({
    product_code: text(it.product_code, 40),
    description: text(it.description, 200),
    grade_name: text(it.grade_name, 80),
    unit: text(it.unit, 10) || 'UN',
    quantity: num(it.quantity),
    unit_price: num(it.unit_price),
    discount: num(it.discount),
    added_at: iso(it.added_at),
  }));
  if (st === 'ABERTA' && !cart.length) throw badRequest('Venda salva sem itens.');
  const subtotal = cart.reduce((s, it) => s + it.quantity * it.unit_price, 0);
  const discount = cart.reduce((s, it) => s + it.discount, 0) + num(p.saleDiscount);
  const saves = (Array.isArray(p.saves) ? p.saves : []).slice(-200).map((s) => ({ at: iso(s.at), operator_name: text(s.operator_name, 120), items_added: num(s.items_added) }));
  const c = p.customer || {};
  const payload = {
    label: text(p.label, 200), notes: text(p.notes, 500), created_at: iso(p.created_at), saved_at: iso(p.saved_at),
    saves, items: cart, discount: Math.round(discount * 100) / 100, subtotal: Math.round(subtotal * 100) / 100,
    total: Math.round((subtotal - discount) * 100) / 100,
    customer: { id: text(c.id, 60), name: text(c.name, 200), doc: text(String(c.doc || '').replace(/\D/g, ''), 20), phone: text(c.phone, 40) },
    links: (Array.isArray(p.links) ? p.links : []).slice(-100).map((l) => ({ token: text(l.token, 64), at: iso(l.at), saved_at: iso(l.saved_at) })),
  };

  // Concluir/excluir sem itens (venda já saiu do PC): só muda a situação da última versão
  if (!cart.length) {
    const { rowCount } = await pool.query(
      `UPDATE ${TB_SAVED_SALES} SET status = $2, sale_uuid = COALESCE($3, sale_uuid), last_operator = COALESCE($4, last_operator), updated_at = NOW()
        WHERE parked_id = $1`,
      [parkedId, st, text(saleUuid, 64), text(user?.full_name || user?.name, 120)],
    );
    return { parked_id: parkedId, status: st, updated: rowCount > 0 };
  }

  await pool.query(
    `INSERT INTO ${TB_SAVED_SALES}
       (parked_id, terminal, label, notes, customer_id, customer_name, customer_doc, customer_phone, items_count, units, total,
        status, saves_count, opened_at, saved_at, operator_name, last_operator, sale_uuid, payload, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,NOW())
     ON CONFLICT (parked_id) DO UPDATE SET
       terminal = EXCLUDED.terminal, label = EXCLUDED.label, notes = EXCLUDED.notes,
       customer_id = EXCLUDED.customer_id, customer_name = EXCLUDED.customer_name, customer_doc = EXCLUDED.customer_doc,
       customer_phone = EXCLUDED.customer_phone, items_count = EXCLUDED.items_count, units = EXCLUDED.units, total = EXCLUDED.total,
       status = EXCLUDED.status, saves_count = EXCLUDED.saves_count, opened_at = COALESCE(${TB_SAVED_SALES}.opened_at, EXCLUDED.opened_at),
       saved_at = EXCLUDED.saved_at, last_operator = EXCLUDED.last_operator, sale_uuid = COALESCE(EXCLUDED.sale_uuid, ${TB_SAVED_SALES}.sale_uuid),
       payload = EXCLUDED.payload, updated_at = NOW()`,
    [parkedId, text(p.terminal, 40), payload.label, payload.notes, payload.customer.id, payload.customer.name, payload.customer.doc,
      payload.customer.phone, cart.length, cart.reduce((s, it) => s + it.quantity, 0), payload.total, st, saves.length || 1,
      payload.created_at, payload.saved_at, text(p.operator_name, 120), text(user?.full_name || user?.name, 120), text(saleUuid, 64),
      JSON.stringify(payload)],
  );
  return { parked_id: parkedId, status: st, updated: true };
}
