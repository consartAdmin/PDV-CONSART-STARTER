// ╔════════════════════════════════════════════════════════════════════╗
// ║ pdvStarterReceipts.repository.js — Comprovante de venda salva por   ║
// ║ link: o cliente abre, confere os produtos retirados e confirma      ║
// ╚════════════════════════════════════════════════════════════════════╝

import crypto from 'node:crypto';
import pool from '../../config/db.js';
import { TB_SAVED_RECEIPTS } from './pdvStarter.constants.js';

/*
 * Venda salva = produtos retirados "na conta", NFC-e só no fechamento do mês.
 * Cada vez que o caixa salva a venda, ele envia uma cópia do comprovante e recebe
 * um link com código aleatório (só quem tem o link abre). O cliente confirma pelo
 * link e o caixa consulta a confirmação. Nada aqui é documento fiscal.
 */
let ready;
export function ensureTable() {
  if (!ready) {
    ready = pool.query(`
      CREATE TABLE IF NOT EXISTS ${TB_SAVED_RECEIPTS} (
        token          VARCHAR(64) PRIMARY KEY,
        parked_id      VARCHAR(64) NOT NULL,
        terminal       VARCHAR(40),
        operator_id    INTEGER,
        operator_name  VARCHAR(120),
        label          TEXT,
        customer_id    TEXT,
        customer_name  TEXT,
        customer_doc   VARCHAR(20),
        customer_phone TEXT,
        total          NUMERIC(14,2),
        payload        JSONB NOT NULL,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        viewed_at      TIMESTAMPTZ,
        confirmed_at   TIMESTAMPTZ,
        confirmed_ip   TEXT,
        confirmed_ua   TEXT
      );
      CREATE INDEX IF NOT EXISTS "pdvSavedReceipts_parked_idx" ON ${TB_SAVED_RECEIPTS} (parked_id);
      ALTER TABLE ${TB_SAVED_RECEIPTS} ADD COLUMN IF NOT EXISTS confirmed_name TEXT;
      ALTER TABLE ${TB_SAVED_RECEIPTS} ADD COLUMN IF NOT EXISTS confirmed_doc VARCHAR(20);
      ALTER TABLE ${TB_SAVED_RECEIPTS} ADD COLUMN IF NOT EXISTS signature TEXT;
      ALTER TABLE ${TB_SAVED_RECEIPTS} ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
      ALTER TABLE ${TB_SAVED_RECEIPTS} ADD COLUMN IF NOT EXISTS deleted_by TEXT;
    `).catch((error) => { ready = null; throw error; });
  }
  return ready;
}

const text = (v, max) => (v == null ? null : String(v).trim().slice(0, max) || null);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  error.code = 'INVALID_RECEIPT';
  return error;
}

/** Normaliza a venda salva enviada pelo caixa (só o que o comprovante mostra). */
function sanitize(p) {
  const cart = Array.isArray(p?.cart) ? p.cart.slice(0, 500) : [];
  if (!p?.id || !cart.length) throw badRequest('Venda salva sem itens.');
  const items = cart.map((it) => ({
    product_code: text(it.product_code, 40),
    description: text(it.description, 200),
    grade_name: text(it.grade_name, 80),
    unit: text(it.unit, 10) || 'UN',
    quantity: num(it.quantity),
    unit_price: num(it.unit_price),
    discount: num(it.discount),
    added_at: text(it.added_at, 40),
  }));
  const subtotal = items.reduce((s, it) => s + it.quantity * it.unit_price, 0);
  const discount = items.reduce((s, it) => s + it.discount, 0) + num(p.saleDiscount);
  const c = p.customer || {};
  return {
    parked_id: text(p.id, 64),
    label: text(p.label, 200),
    notes: text(p.notes, 500),
    created_at: text(p.created_at, 40),
    saved_at: text(p.saved_at, 40),
    saves: (Array.isArray(p.saves) ? p.saves : []).slice(-200).map((s) => ({ at: text(s.at, 40), operator_name: text(s.operator_name, 120) })),
    customer: { id: text(c.id, 60), name: text(c.name, 200), doc: text(String(c.doc || '').replace(/\D/g, ''), 20), phone: text(c.phone, 40) },
    items,
    subtotal: Math.round(subtotal * 100) / 100,
    discount: Math.round(discount * 100) / 100,
    total: Math.round((subtotal - discount) * 100) / 100,
  };
}

/** Grava o comprovante desta versão da venda salva e devolve o código do link. */
export async function createSavedReceipt(parked, { user, terminal, storeName }) {
  await ensureTable();
  const data = sanitize(parked);
  const token = crypto.randomBytes(24).toString('base64url');
  await pool.query(
    `INSERT INTO ${TB_SAVED_RECEIPTS}
       (token, parked_id, terminal, operator_id, operator_name, label, customer_id, customer_name, customer_doc, customer_phone, total, payload)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [token, data.parked_id, text(terminal, 40), user?.id ?? null, text(user?.full_name || user?.name, 120), data.label,
      data.customer.id, data.customer.name, data.customer.doc, data.customer.phone, data.total,
      JSON.stringify({ ...data, store_name: text(storeName, 200), terminal: text(terminal, 40) })],
  );
  return { token, created_at: new Date().toISOString() };
}

/** Situação dos links (o caixa consulta para mostrar "Confirmado pelo cliente"). */
export async function receiptStatus(tokens) {
  await ensureTable();
  const list = [...new Set((tokens || []).map((t) => String(t).trim()).filter(Boolean))].slice(0, 200);
  if (!list.length) return [];
  const { rows } = await pool.query(
    `SELECT token, parked_id, created_at, viewed_at, confirmed_at, confirmed_name, confirmed_doc FROM ${TB_SAVED_RECEIPTS} WHERE token = ANY($1::text[])`,
    [list],
  );
  return rows;
}

export async function findReceipt(token) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(String(token || ''))) return null;
  await ensureTable();
  const { rows } = await pool.query(`SELECT * FROM ${TB_SAVED_RECEIPTS} WHERE token = $1 AND deleted_at IS NULL`, [token]);
  const row = rows[0];
  if (row && !row.viewed_at) {
    await pool.query(`UPDATE ${TB_SAVED_RECEIPTS} SET viewed_at = NOW() WHERE token = $1 AND viewed_at IS NULL`, [token]).catch(() => {});
  }
  return row || null;
}

/** CPF (11) ou CNPJ (14) com dígitos verificadores válidos. */
export function validDoc(value) {
  const d = String(value || '').replace(/\D/g, '');
  if (d.length === 11) {
    if (/^(\d)\1{10}$/.test(d)) return false;
    const dv = (n) => { let s = 0; for (let i = 0; i < n; i += 1) s += Number(d[i]) * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
    return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
  }
  if (d.length === 14) {
    if (/^(\d)\1{13}$/.test(d)) return false;
    const dv = (n) => { const w = n === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]; const s = w.reduce((acc, x, i) => acc + Number(d[i]) * x, 0); const r = s % 11; return r < 2 ? 0 : 11 - r; };
    return dv(12) === Number(d[12]) && dv(13) === Number(d[13]);
  }
  return false;
}

/** Confere nome, CPF/CNPJ e assinatura enviados pela página. Devolve a mensagem de erro ou null. */
export function checkConfirmation({ name, doc, signature }) {
  if (String(name || '').trim().split(/\s+/).filter(Boolean).length < 2) return 'Informe seu nome completo.';
  if (!validDoc(doc)) return 'CPF ou CNPJ inválido.';
  const sig = String(signature || '');
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sig)) return 'Assine no quadro antes de confirmar.';
  if (sig.length < 1500) return 'Assine no quadro antes de confirmar.';
  if (sig.length > 400000) return 'Assinatura muito grande. Limpe o quadro e assine de novo.';
  return null;
}

/** Cliente confirmou no link com nome, CPF/CNPJ e assinatura. A primeira confirmação vale. */
export async function confirmReceipt(token, { ip, userAgent, name, doc, signature }) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(String(token || ''))) return null;
  await ensureTable();
  await pool.query(
    `UPDATE ${TB_SAVED_RECEIPTS}
        SET confirmed_at = NOW(), confirmed_ip = $2, confirmed_ua = $3,
            confirmed_name = $4, confirmed_doc = $5, signature = $6
      WHERE token = $1 AND confirmed_at IS NULL AND deleted_at IS NULL`,
    [token, text(ip, 80), text(userAgent, 300), text(String(name || '').toUpperCase(), 200), String(doc || '').replace(/\D/g, '').slice(0, 20), String(signature || '')],
  );
  const { rows } = await pool.query(`SELECT * FROM ${TB_SAVED_RECEIPTS} WHERE token = $1`, [token]);
  return rows[0] || null;
}

/** Tela Controle do PDV: exclui um link que o cliente ainda não confirmou. O link deixa de abrir. */
export async function deletePendingReceipt(token, user) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(String(token || ''))) return null;
  await ensureTable();
  const { rows } = await pool.query(`SELECT token, confirmed_at, deleted_at FROM ${TB_SAVED_RECEIPTS} WHERE token = $1`, [token]);
  if (!rows[0] || rows[0].deleted_at) return null;
  if (rows[0].confirmed_at) {
    const error = new Error('Confirmação já feita pelo cliente não pode ser excluída.');
    error.statusCode = 409;
    error.code = 'RECEIPT_CONFIRMED';
    throw error;
  }
  const { rowCount } = await pool.query(
    `UPDATE ${TB_SAVED_RECEIPTS} SET deleted_at = NOW(), deleted_by = $2 WHERE token = $1 AND confirmed_at IS NULL AND deleted_at IS NULL`,
    [token, text(user?.name || user?.user_id, 120)],
  );
  if (!rowCount) return null;
  return { token, deleted: true };
}
