// ╔════════════════════════════════════════════════════════════════════╗
// ║ pdvControl.repository.js — Controle do PDV (tela do ERP)            ║
// ║ Caixas · Vendas salvas (comprovantes) · Cancelamentos / sem fiscal  ║
// ╚════════════════════════════════════════════════════════════════════╝

import pool from '../../config/db.js';
import {
  TB_SALES,
  TB_SALES_ITEMS,
  TB_CASH_SESSIONS,
  TB_CASH_MOVEMENTS,
  TB_SAVED_SALES,
  TB_SAVED_RECEIPTS,
  TB_RETURNS,
  NFCE_NON_FISCAL,
} from '../pdvStarter/pdvStarter.constants.js';
import { getSummary } from '../pdvStarter/pdvStarterCash.repository.js';
import { ensureSavedSalesTable } from '../pdvStarter/pdvStarterSavedSales.repository.js';
import { ensureTable as ensureReceiptsTable } from '../pdvStarter/pdvStarterReceipts.repository.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v) => (DAY.test(String(v || '')) ? String(v) : null);
const lim = (v, def = 200, max = 1000) => Math.min(Math.max(Number(v) || def, 1), max);

/** Filtros comuns: período (data inicial/final, inclusivas) e caixa. */
function range(col, { from, to }, params, where) {
  if (day(from)) { params.push(day(from)); where.push(`${col} >= $${params.length}::date`); }
  if (day(to)) { params.push(day(to)); where.push(`${col} < ($${params.length}::date + 1)`); }
}

/* ── Caixas ──────────────────────────────────────────────────────── */
export async function listSessions({ from, to, terminal, status, limit } = {}) {
  const params = [];
  const where = [];
  range('s.opened_at', { from, to }, params, where);
  if (terminal) { params.push(String(terminal).trim()); where.push(`s.terminal = $${params.length}`); }
  if (['ABERTO', 'FECHADO'].includes(String(status || '').toUpperCase())) { params.push(String(status).toUpperCase()); where.push(`s.status = $${params.length}`); }
  params.push(lim(limit));
  const { rows } = await pool.query(
    `SELECT s.session_id, s.terminal, s.operator_name, s.opened_at, s.opening_amount, s.status,
            s.closed_at, s.closed_by_name, s.difference, s.counted, s.expected,
            COALESCE(v.sales, 0)::int AS sales, COALESCE(v.total, 0)::float AS total,
            COALESCE(v.canceled, 0)::int AS canceled, COALESCE(v.non_fiscal, 0)::int AS non_fiscal,
            COALESCE(m.sangrias, 0)::float AS sangrias, COALESCE(m.suprimentos, 0)::float AS suprimentos
       FROM ${TB_CASH_SESSIONS} s
       LEFT JOIN LATERAL (
         SELECT COUNT(*) FILTER (WHERE COALESCE(status, '') <> 'CANCELADA') AS sales,
                SUM(total) FILTER (WHERE COALESCE(status, '') <> 'CANCELADA') AS total,
                COUNT(*) FILTER (WHERE status = 'CANCELADA') AS canceled,
                COUNT(*) FILTER (WHERE nfce_status = $${params.length + 1} AND COALESCE(status, '') <> 'CANCELADA') AS non_fiscal
           FROM ${TB_SALES} WHERE session_id = s.session_id
       ) v ON true
       LEFT JOIN LATERAL (
         SELECT SUM(amount) FILTER (WHERE movement_type = 'SANGRIA') AS sangrias,
                SUM(amount) FILTER (WHERE movement_type = 'SUPRIMENTO') AS suprimentos
           FROM ${TB_CASH_MOVEMENTS} WHERE session_id = s.session_id
       ) m ON true
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY s.opened_at DESC
      LIMIT $${params.length}`,
    [...params, NFCE_NON_FISCAL],
  );
  const { rows: terminals } = await pool.query(`SELECT DISTINCT terminal FROM ${TB_CASH_SESSIONS} ORDER BY terminal`);
  return { sessions: rows, terminals: terminals.map((t) => t.terminal) };
}

export async function sessionDetail(id) {
  const summary = await getSummary(id);
  const { rows: sales } = await pool.query(
    `SELECT sale_id, pdv_uuid, sold_at, customer_name, customer_doc, total, status, nfce_status, nfce_number, operator_name, payments, cancel_reason
       FROM ${TB_SALES} WHERE session_id = $1 ORDER BY sold_at DESC NULLS LAST, sale_id DESC LIMIT 500`,
    [id],
  );
  return { ...summary, sales };
}

/* ── Vendas salvas ───────────────────────────────────────────────── */
export async function listSavedSales({ status, q, from, to, limit } = {}) {
  await Promise.all([ensureSavedSalesTable(), ensureReceiptsTable()]);
  const params = [];
  const where = [];
  const st = String(status || 'ABERTA').toUpperCase();
  if (st !== 'TODAS') { params.push(st); where.push(`v.status = $${params.length}`); }
  range('v.saved_at', { from, to }, params, where);
  const term = String(q || '').trim();
  if (term) {
    params.push(`%${term}%`);
    const i = params.length;
    const digits = term.replace(/\D/g, '');
    let docCond = '';
    if (digits.length >= 3) { params.push(`${digits}%`); docCond = ` OR v.customer_doc LIKE $${params.length}`; }
    where.push(`(v.label ILIKE $${i} OR v.customer_name ILIKE $${i}${docCond})`);
  }
  params.push(lim(limit));
  const { rows } = await pool.query(
    `SELECT v.parked_id, v.terminal, v.label, v.customer_id, v.customer_name, v.customer_doc, v.customer_phone,
            v.items_count, v.units::float AS units, v.total::float AS total, v.status, v.saves_count,
            v.opened_at, v.saved_at, v.operator_name, v.last_operator, v.sale_uuid,
            r.token AS last_token, r.created_at AS link_at, r.confirmed_at, r.confirmed_name, r.confirmed_doc,
            (r.token IS NOT NULL AND r.created_at >= v.saved_at - INTERVAL '5 seconds') AS link_current
       FROM ${TB_SAVED_SALES} v
       LEFT JOIN LATERAL (
         SELECT token, created_at, confirmed_at, confirmed_name, confirmed_doc
           FROM ${TB_SAVED_RECEIPTS} WHERE parked_id = v.parked_id AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1
       ) r ON true
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY v.saved_at DESC NULLS LAST
      LIMIT $${params.length}`,
    params,
  );
  const { rows: totals } = await pool.query(
    `SELECT COUNT(*)::int AS open_count, COALESCE(SUM(total), 0)::float AS open_total FROM ${TB_SAVED_SALES} WHERE status = 'ABERTA'`,
  );
  return { saved: rows, totals: totals[0] };
}

/** Comprovante de produtos retirados: última versão + todos os links e confirmações (com assinatura). */
export async function savedSaleDetail(parkedId) {
  await Promise.all([ensureSavedSalesTable(), ensureReceiptsTable()]);
  const { rows } = await pool.query(`SELECT * FROM ${TB_SAVED_SALES} WHERE parked_id = $1`, [parkedId]);
  const { rows: receipts } = await pool.query(
    `SELECT token, created_at, viewed_at, confirmed_at, confirmed_name, confirmed_doc, confirmed_ip, signature,
            total::float AS total, operator_name, payload
       FROM ${TB_SAVED_RECEIPTS} WHERE parked_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC`,
    [parkedId],
  );
  if (!rows[0] && !receipts.length) return null;
  // Vendas que só têm link (salvas antes da sincronização): usa o último comprovante enviado
  const sale = rows[0] || {
    parked_id: parkedId, status: 'ABERTA', label: receipts[0].payload?.label, terminal: receipts[0].payload?.terminal,
    customer_name: receipts[0].payload?.customer?.name, customer_doc: receipts[0].payload?.customer?.doc,
    total: receipts[0].total, saved_at: receipts[0].payload?.saved_at, opened_at: receipts[0].payload?.created_at,
    payload: receipts[0].payload,
  };
  return { sale, receipts: receipts.map(({ payload, ...r }) => ({ ...r, saved_at: payload?.saved_at || null })) };
}

/* ── Cancelamentos, devoluções e sem valor fiscal ────────────────── */
async function listReturns({ from, to, terminal, limit }) {
  const params = [];
  const where = [`r.status = 'CONCLUIDA'`];
  range('r.created_at', { from, to }, params, where);
  if (terminal) { params.push(String(terminal).trim()); where.push(`r.terminal = $${params.length}`); }
  params.push(lim(limit, 300));
  try {
    const { rows } = await pool.query(
      `SELECT r.return_id, r.sale_id, r.sale_uuid AS pdv_uuid, r.created_at AS sold_at, r.terminal, r.session_id, r.operator_name,
              r.customer_name, r.customer_doc, r.total::float AS total, r.reason AS cancel_reason, r.finished_at AS canceled_at,
              r.refund_method, r.authorized_by, r.credit_code, r.nfe_number, r.nfe_key, r.nfe_pdf_url,
              'DEVOLUCAO' AS kind, jsonb_array_length(COALESCE(r.items, '[]'::jsonb))::int AS items
         FROM ${TB_RETURNS} r
        WHERE ${where.join(' AND ')}
        ORDER BY r.created_at DESC
        LIMIT $${params.length}`,
      params,
    );
    return rows;
  } catch (error) {
    if (error.code === '42P01') return []; // tabela ainda não criada (ERP sem o caixa 1.14)
    throw error;
  }
}

export async function listOccurrences({ from, to, type, terminal, limit } = {}) {
  const t = String(type || 'TODOS').toUpperCase();
  let rows = [];
  if (t !== 'DEVOLUCAO') {
    const params = [NFCE_NON_FISCAL];
    const where = [];
    if (t === 'CANCELADA') where.push(`s.status = 'CANCELADA'`);
    else if (t === 'SEM_VALOR_FISCAL') where.push(`s.nfce_status = $1 AND COALESCE(s.status, '') <> 'CANCELADA'`);
    else where.push(`(s.status = 'CANCELADA' OR s.nfce_status = $1)`);
    range('COALESCE(s.sold_at, s.created_at)', { from, to }, params, where);
    if (terminal) { params.push(String(terminal).trim()); where.push(`s.terminal = $${params.length}`); }
    params.push(lim(limit, 300));
    ({ rows } = await pool.query(
      `SELECT s.sale_id, s.pdv_uuid, COALESCE(s.sold_at, s.created_at) AS sold_at, s.terminal, s.session_id, s.operator_name,
              s.customer_name, s.customer_doc, s.total::float AS total, s.status, s.nfce_status, s.nfce_number, s.canceled_at, s.cancel_reason,
              s.canceled_by, s.cancel_protocol,
              CASE WHEN s.status = 'CANCELADA' THEN 'CANCELADA' ELSE 'SEM_VALOR_FISCAL' END AS kind,
              (SELECT COUNT(*)::int FROM ${TB_SALES_ITEMS} i WHERE i.sale_id = s.sale_id) AS items
         FROM ${TB_SALES} s
        WHERE ${where.join(' AND ')}
        ORDER BY COALESCE(s.sold_at, s.created_at) DESC
        LIMIT $${params.length}`,
      params,
    ));
  }
  if (t === 'TODOS' || t === 'DEVOLUCAO') {
    rows = [...rows, ...(await listReturns({ from, to, terminal, limit }))]
      .sort((a, b) => new Date(b.sold_at) - new Date(a.sold_at));
  }
  const byOperator = new Map();
  for (const r of rows) {
    const k = r.operator_name || '—';
    const o = byOperator.get(k) || { operator_name: k, canceled: 0, canceled_total: 0, non_fiscal: 0, non_fiscal_total: 0, returns: 0, returns_total: 0 };
    if (r.kind === 'CANCELADA') { o.canceled += 1; o.canceled_total += Number(r.total || 0); }
    else if (r.kind === 'DEVOLUCAO') { o.returns += 1; o.returns_total += Number(r.total || 0); }
    else { o.non_fiscal += 1; o.non_fiscal_total += Number(r.total || 0); }
    byOperator.set(k, o);
  }
  return {
    occurrences: rows,
    by_operator: [...byOperator.values()].sort((a, b) => (b.canceled + b.non_fiscal + b.returns) - (a.canceled + a.non_fiscal + a.returns)),
  };
}
