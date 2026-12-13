// ╔════════════════════════════════════════════════════════════════════╗
// ║ pdvStarterReturns.repository.js — Cancelar NFC-e e Devolução        ║
// ║ ✔ Cancelar: evento de cancelamento na SEFAZ (até 30 min), venda     ║
// ║   CANCELADA, itens voltam ao estoque, estorno no caixa              ║
// ║ ✔ Devolução: NF-e de entrada (finalidade 4) referenciando a NFC-e,  ║
// ║   itens voltam ao estoque e o valor sai do caixa (ou vale-troca)    ║
// ╚════════════════════════════════════════════════════════════════════╝

import crypto from 'node:crypto';
import pool from '../../config/db.js';
import {
  TB_SALES,
  TB_SALES_ITEMS,
  TB_RETURNS,
  NFCE_NON_FISCAL,
  NFCE_CANCEL_MINUTES,
  REFUND_METHODS,
  RETURN_AUTH_ROLES,
} from './pdvStarter.constants.js';
import { toMoney, toQty, cleanText, onlyDigits, pdvError } from './pdvStarter.utils.js';
import { returnStock } from './pdvStarterStock.repository.js';
import { getOpenSession, getSession, insertRefundMovement } from './pdvStarterCash.repository.js';
import { itemDiscounts, buildReturnNfePayload } from './pdvStarterNfce.repository.js';
import { verifyCredentials } from '../pdv_logins/pdv_logins.index.js';
import {
  request as apiRequest,
  errorMessageFrom,
  getBaseUrl,
  toErpEnvironment,
} from '../nfeApi/nfeApiClient.repository.js';

async function loadSale(db, pdvUuid) {
  const { rows } = await db.query(`SELECT * FROM ${TB_SALES} WHERE pdv_uuid = $1 LIMIT 1`, [cleanText(pdvUuid, 64)]);
  return rows[0] || null;
}

async function loadItems(db, saleId) {
  const { rows } = await db.query(
    `SELECT * FROM ${TB_SALES_ITEMS} WHERE sale_id = $1 ORDER BY item_number NULLS LAST, product_code`,
    [saleId],
  );
  return rows.map((r) => ({
    ...r,
    quantity: Number(r.quantity),
    unit_price: Number(r.unit_price),
    discount: Number(r.discount || 0),
    unit_factor: Number(r.unit_factor) > 0 ? Number(r.unit_factor) : 1,
  }));
}

/** O que já foi devolvido de cada item (item_number → quantidade), sem contar devoluções com erro. */
async function returnedByItem(db, saleId, exceptUuid = null) {
  const { rows } = await db.query(
    `SELECT items FROM ${TB_RETURNS} WHERE sale_id = $1 AND status <> 'ERRO' AND ($2::text IS NULL OR return_uuid <> $2)`,
    [String(saleId), exceptUuid],
  );
  const map = new Map();
  for (const r of rows) {
    for (const it of Array.isArray(r.items) ? r.items : []) {
      map.set(Number(it.item_number), toQty((map.get(Number(it.item_number)) || 0) + Number(it.quantity || 0)));
    }
  }
  return map;
}

/** Valor líquido de cada item (desconto do item + desconto da venda rateado). */
function netItems(sale, items) {
  const discounts = itemDiscounts(sale, items);
  return items.map((it, i) => ({ ...it, net_total: toMoney(it.quantity * it.unit_price - discounts[i]), net_discount: discounts[i] }));
}

/** Minutos desde a autorização da NFC-e (null se não houver data). */
function minutesSinceAuthorization(sale) {
  const at = Date.parse(sale.nfce_authorized_at || sale.nfce_issued_at || '');
  return Number.isFinite(at) ? (Date.now() - at) / 60000 : null;
}

/* =========================================================================
 * ✖️ Cancelar
 * ========================================================================= */

async function cancelAtSefaz(sale, reason) {
  const res = await apiRequest('POST', `/v1/nfce/${sale.nfce_key}/cancel`, { data: { reason } });
  if (res.status === 200 && res.data?.status === 'cancelled') return res.data;
  // Já cancelada antes (resposta perdida na tentativa anterior): confirma na API
  if (res.status === 409) {
    const again = await apiRequest('GET', `/v1/nfce/${sale.nfce_key}`);
    if (again.status === 200 && again.data?.status === 'cancelled') return again.data;
  }
  if (res.networkError || res.status >= 500) {
    throw pdvError(`Sem resposta da SEFAZ/API fiscal. Tente de novo. (${errorMessageFrom(res)})`, 'NFCE_CANCEL_UNAVAILABLE', 503);
  }
  throw pdvError(errorMessageFrom(res) || 'A SEFAZ não aceitou o cancelamento.', 'NFCE_CANCEL_REJECTED', 422);
}

/**
 * Cancela a venda. Com NFC-e autorizada, cancela antes na SEFAZ (motivo de 15 a 255 caracteres).
 * Venda sem valor fiscal ou com NFC-e nunca autorizada: cancelamento só no ERP.
 */
export async function cancelSale(pdvUuid, { reason, restock = true } = {}, user) {
  const sale = await loadSale(pool, pdvUuid);
  if (!sale) throw pdvError('Venda não encontrada.', 'SALE_NOT_FOUND', 404);
  if (sale.status === 'CANCELADA') throw pdvError('Esta venda já está cancelada.', 'SALE_ALREADY_CANCELED', 409);

  const text = String(reason || '').replace(/\s+/g, ' ').trim();
  if (text.length < 15) throw pdvError('Escreva o motivo com pelo menos 15 caracteres.', 'CANCEL_REASON_TOO_SHORT', 400);

  const { rows: done } = await pool.query(`SELECT 1 FROM ${TB_RETURNS} WHERE sale_id = $1 AND status <> 'ERRO' LIMIT 1`, [String(sale.sale_id)]);
  if (done.length) throw pdvError('Esta venda já tem devolução: não pode mais ser cancelada.', 'SALE_HAS_RETURNS', 409);

  const fiscal = sale.nfce_status === 'AUTORIZADA';
  if (['PROCESSANDO', 'PENDENTE'].includes(sale.nfce_status) && sale.nfce_key) {
    throw pdvError('A NFC-e ainda está em processamento na SEFAZ. Consulte (Retransmitir) antes de cancelar.', 'NFCE_PROCESSING', 409);
  }

  let record = null;
  if (fiscal) {
    const minutes = minutesSinceAuthorization(sale);
    if (minutes != null && minutes > NFCE_CANCEL_MINUTES + 0.5) {
      throw pdvError(`Passaram ${Math.floor(minutes)} minutos da autorização: a SEFAZ só cancela até ${NFCE_CANCEL_MINUTES} minutos. Use Devolução.`, 'NFCE_CANCEL_DEADLINE', 422);
    }
    record = await cancelAtSefaz(sale, text.slice(0, 255));
  }

  const items = await loadItems(pool, sale.sale_id);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Estoque: só volta o que a venda baixou (homologação não baixa)
    let stock = { status: 'NAO_DEVOLVIDO', details: [] };
    if (restock && sale.stock_status !== 'HOMOLOGACAO') {
      stock = await returnStock(client, {
        sale, kind: 'CANCELAMENTO', originTable: 'pdvSales', originId: sale.sale_id, user_name: user.full_name,
        label: `${fiscal ? `Cancelamento NFC-e ${sale.nfce_number}` : 'Venda cancelada'} · PDV ${sale.terminal || ''} nº ${sale.sale_id}`.replace(/\s+/g, ' '),
      }, items);
    }

    // Caixa: venda cancelada no caixa ainda aberto já sai do fechamento sozinha.
    // Caixa da venda já fechado: o estorno sai do caixa aberto agora neste terminal.
    const refunds = [];
    const saleSession = sale.session_id ? await getSession(sale.session_id) : null;
    if (!saleSession || saleSession.status !== 'ABERTO') {
      const open = await getOpenSession(user.terminal || sale.terminal);
      const payments = Array.isArray(sale.payments) ? sale.payments : [];
      let change = Number(sale.troco || 0);
      for (const p of payments) {
        let amount = Number(p.amount || 0);
        if (p.method === 'DINHEIRO' && change > 0) { const c = Math.min(change, amount); amount -= c; change -= c; }
        const mov = await insertRefundMovement(client, {
          sessionId: open?.session_id, type: 'ESTORNO', method: p.method, amount, user, saleId: sale.sale_id,
          reason: `Estorno da venda cancelada nº ${sale.sale_id}${fiscal ? ` (NFC-e ${sale.nfce_number})` : ''}`,
        });
        if (mov) refunds.push(mov);
      }
    }

    const details = { restock: Boolean(restock), stock, refunds: refunds.map((m) => ({ movement_id: m.movement_id, method: m.payment_method, amount: Number(m.amount) })) };
    const { rows } = await client.query(
      `UPDATE ${TB_SALES}
          SET status = 'CANCELADA', canceled_at = NOW(), cancel_reason = $2, canceled_by = $3, cancel_details = $4::jsonb,
              cancel_protocol = COALESCE($5, cancel_protocol),
              nfce_status = CASE WHEN $6 THEN 'CANCELADA' ELSE nfce_status END,
              nfce_message = CASE WHEN $6 THEN $7 ELSE nfce_message END
        WHERE sale_id = $1
        RETURNING *`,
      [sale.sale_id, text, user.full_name, JSON.stringify(details), record?.cancellation?.protocolNumber ?? null,
        fiscal, record ? `${record.statusCode || '101'} - ${record.statusReason || 'Cancelamento homologado'}` : null],
    );
    await client.query('COMMIT');
    return { sale: rows[0], cancellation: record?.cancellation ?? null, stock, refunds: details.refunds };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (fiscal) error.message = `NFC-e cancelada na SEFAZ, mas o ERP não gravou: ${error.message}. Tente de novo.`;
    throw error;
  } finally {
    client.release();
  }
}

/* =========================================================================
 * ↩️ Devolução
 * ========================================================================= */

async function authorize(user, authorizer) {
  if (RETURN_AUTH_ROLES.has(String(user.role || '').toLowerCase())) return user.full_name;
  if (!authorizer?.username || !authorizer?.password) {
    throw pdvError('Devolução precisa da senha de um supervisor.', 'RETURN_AUTH_REQUIRED', 403);
  }
  const boss = await verifyCredentials(authorizer.username, authorizer.password);
  if (!boss || !RETURN_AUTH_ROLES.has(String(boss.role || '').toLowerCase())) {
    throw pdvError('Usuário ou senha do supervisor inválidos.', 'RETURN_AUTH_INVALID', 403);
  }
  return boss.full_name;
}

function returnView(row) {
  if (!row) return null;
  return {
    return_id: row.return_id,
    return_uuid: row.return_uuid,
    sale_id: row.sale_id,
    status: row.status,
    message: row.message,
    total: Number(row.total || 0),
    refund_method: row.refund_method,
    items: row.items,
    customer_name: row.customer_name,
    customer_doc: row.customer_doc,
    reason: row.reason,
    authorized_by: row.authorized_by,
    operator_name: row.operator_name,
    credit_code: row.credit_code,
    stock_status: row.stock_status,
    created_at: row.created_at,
    finished_at: row.finished_at,
    nfe: row.nfe_key || row.nfe_number ? {
      key: row.nfe_key, number: row.nfe_number, series: row.nfe_series, protocol: row.nfe_protocol,
      environment: row.nfe_environment, pdf_url: row.nfe_pdf_url,
    } : null,
  };
}

const creditCode = () => `VT-${crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6)}`;

/** Estoque, caixa e venda: só depois da NF-e autorizada (ou na hora, para venda sem valor fiscal). */
async function finishReturn(ret, sale, user) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: lock } = await client.query(`SELECT * FROM ${TB_RETURNS} WHERE return_id = $1 FOR UPDATE`, [ret.return_id]);
    if (lock[0]?.status === 'CONCLUIDA') { await client.query('ROLLBACK'); return lock[0]; }

    let stock = { status: 'NAO_DEVOLVIDO', details: [] };
    if (ret.restock && sale.stock_status !== 'HOMOLOGACAO') {
      stock = await returnStock(client, {
        sale, kind: 'DEVOLUCAO', originTable: 'pdvReturns', originId: ret.return_id, user_name: user.full_name,
        label: `Devolução PDV nº ${ret.return_id} · venda ${sale.sale_id}${ret.nfe_number ? ` · NF-e ${ret.nfe_number}` : ''}`,
      }, ret.items);
    } else if (sale.stock_status === 'HOMOLOGACAO') {
      stock = { status: 'HOMOLOGACAO', details: [] };
    }

    let credit = null;
    if (ret.refund_method === 'VALE_TROCA') {
      credit = creditCode();
    } else {
      const open = await getOpenSession(ret.terminal || user.terminal);
      await insertRefundMovement(client, {
        sessionId: open?.session_id, type: 'DEVOLUCAO', method: ret.refund_method, amount: ret.total, user,
        saleId: sale.sale_id, returnId: ret.return_id,
        reason: `Devolução nº ${ret.return_id} da venda ${sale.sale_id}${ret.nfe_number ? ` (NF-e ${ret.nfe_number})` : ''}`,
      });
    }

    await client.query(
      `UPDATE ${TB_SALES} SET returned_total = COALESCE(returned_total, 0) + $2 WHERE sale_id = $1`,
      [sale.sale_id, ret.total],
    );
    const { rows } = await client.query(
      `UPDATE ${TB_RETURNS}
          SET status = 'CONCLUIDA', stock_status = $2, stock_details = $3::jsonb, credit_code = $4, finished_at = NOW()
        WHERE return_id = $1 RETURNING *`,
      [ret.return_id, stock.status, JSON.stringify(stock.details), credit],
    );
    await client.query('COMMIT');
    return rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function saveNfe(returnId, record, status, message) {
  const urls = record?.accessKey && ['authorized', 'cancelled'].includes(record.status)
    ? `${getBaseUrl()}/v1/invoices/${record.accessKey}/pdf` : null;
  const { rows } = await pool.query(
    `UPDATE ${TB_RETURNS}
        SET status = $2, message = $3, nfe_key = COALESCE($4, nfe_key), nfe_number = COALESCE($5, nfe_number),
            nfe_series = COALESCE($6, nfe_series), nfe_protocol = COALESCE($7, nfe_protocol),
            nfe_environment = COALESCE($8, nfe_environment), nfe_pdf_url = COALESCE($9, nfe_pdf_url)
      WHERE return_id = $1 RETURNING *`,
    [returnId, status, message ? String(message).slice(0, 1000) : null, record?.accessKey ?? null,
      record?.number != null ? String(record.number) : null, record?.series != null ? String(record.series) : null,
      record?.protocolNumber ?? null, record?.environment ? toErpEnvironment(record.environment) : null, urls],
  );
  return rows[0];
}

/** Resultado da API → status da devolução. */
async function applyNfe(ret, record) {
  const msg = record.statusCode ? `${record.statusCode} - ${record.statusReason}` : (record.lastError ?? null);
  if (record.status === 'authorized') return saveNfe(ret.return_id, record, 'AUTORIZADA', msg);
  if (['rejected', 'denied'].includes(record.status)) return saveNfe(ret.return_id, record, 'ERRO', msg);
  return saveNfe(ret.return_id, record, 'PROCESSANDO', msg || 'SEFAZ ainda processando a nota de devolução.');
}

async function issueReturnNfe(ret, sale) {
  // Já tem chave e ficou em aberto: consulta em vez de emitir outra
  if (ret.nfe_key && ret.status === 'PROCESSANDO') {
    const res = await apiRequest('POST', `/v1/invoices/${ret.nfe_key}/sync`);
    if (res.status === 200 && res.data?.accessKey) return applyNfe(ret, res.data);
    return saveNfe(ret.return_id, null, 'PROCESSANDO', errorMessageFrom(res));
  }

  const { rows: att } = await pool.query(
    `UPDATE ${TB_RETURNS} SET nfe_attempts = COALESCE(nfe_attempts, 0) + 1 WHERE return_id = $1 RETURNING nfe_attempts`,
    [ret.return_id],
  );
  const payload = await buildReturnNfePayload(
    sale,
    ret.items,
    { name: ret.customer_name, doc: ret.customer_doc },
    { reason: ret.reason, returnUuid: ret.return_uuid, attempt: att[0]?.nfe_attempts || 1 },
  );
  const res = await apiRequest('POST', '/v1/invoices', { data: payload });
  if (res.data?.accessKey) return applyNfe(ret, res.data);
  if (res.networkError || res.status >= 500) return saveNfe(ret.return_id, null, 'ERRO', `Sem resposta da API fiscal: ${errorMessageFrom(res)}`);
  return saveNfe(ret.return_id, null, 'ERRO', errorMessageFrom(res));
}

function normalizeReturn(payload, sale, items, already) {
  const returnUuid = cleanText(payload?.return_uuid, 64);
  if (!returnUuid) throw pdvError('Devolução sem identificador (return_uuid).', 'RETURN_UUID_REQUIRED', 400);

  const method = String(payload?.refund_method || '').toUpperCase();
  if (!REFUND_METHODS.has(method)) throw pdvError('Escolha como devolver o dinheiro.', 'INVALID_REFUND_METHOD', 400);

  const reason = String(payload?.reason || '').replace(/\s+/g, ' ').trim();
  if (reason.length < 5) throw pdvError('Informe o motivo da devolução.', 'RETURN_REASON_REQUIRED', 400);

  const net = netItems(sale, items);
  const chosen = [];
  for (const req of Array.isArray(payload?.items) ? payload.items : []) {
    const qty = toQty(req.quantity);
    if (!(qty > 0)) continue;
    const it = net.find((x) => Number(x.item_number) === Number(req.item_number));
    if (!it) throw pdvError(`Item ${req.item_number} não pertence à venda.`, 'INVALID_RETURN_ITEM', 400);
    const left = toQty(it.quantity - (already.get(Number(it.item_number)) || 0));
    if (qty > left + 0.0005) {
      throw pdvError(`${it.description || it.product_code}: só restam ${left} para devolver.`, 'RETURN_QTY_EXCEEDED', 400, { item_number: it.item_number, left });
    }
    const ratio = qty / it.quantity;
    chosen.push({
      item_number: Number(it.item_number),
      product_code: it.product_code,
      description: it.description,
      barcode: it.barcode,
      unit: it.unit,
      unit_factor: it.unit_factor,
      product_grade_id: it.product_grade_id,
      grade_id: it.grade_id,
      grade_name: it.grade_name,
      quantity: qty,
      unit_price: it.unit_price,
      discount: toMoney(it.net_discount * ratio),
      total: toMoney(it.net_total * ratio),
    });
  }
  if (!chosen.length) throw pdvError('Escolha pelo menos um item e a quantidade a devolver.', 'RETURN_WITHOUT_ITEMS', 400);

  return {
    return_uuid: returnUuid,
    refund_method: method,
    reason: reason.slice(0, 500),
    restock: payload?.restock !== false,
    customer_name: cleanText(payload?.customer_name, 200),
    customer_doc: onlyDigits(payload?.customer_doc),
    items: chosen,
    total: toMoney(chosen.reduce((s, it) => s + it.total, 0)),
  };
}

/**
 * Devolução de itens de uma venda. Idempotente por return_uuid: o caixa pode reenviar
 * (por exemplo, quando a SEFAZ demorou) sem gerar outra nota.
 */
export async function createReturn(salePdvUuid, payload, user) {
  const sale = await loadSale(pool, salePdvUuid);
  if (!sale) throw pdvError('Venda não encontrada.', 'SALE_NOT_FOUND', 404);
  if (sale.status === 'CANCELADA') throw pdvError('Venda cancelada não aceita devolução.', 'SALE_CANCELED', 409);

  const nonFiscal = sale.nfce_status === NFCE_NON_FISCAL;
  if (!nonFiscal && sale.nfce_status !== 'AUTORIZADA') {
    throw pdvError('A NFC-e desta venda não está autorizada: use Cancelar venda.', 'NFCE_NOT_AUTHORIZED', 409);
  }

  const uuid = cleanText(payload?.return_uuid, 64);
  const { rows: prev } = await pool.query(`SELECT * FROM ${TB_RETURNS} WHERE return_uuid = $1`, [uuid]);
  let ret = prev[0] || null;
  if (ret?.status === 'CONCLUIDA') return { ret: returnView(ret), duplicated: true };

  if (!ret) {
    const authorizedBy = await authorize(user, payload?.authorizer);
    const items = await loadItems(pool, sale.sale_id);
    const data = normalizeReturn(payload, sale, items, await returnedByItem(pool, sale.sale_id));
    if (!nonFiscal) {
      const doc = data.customer_doc || '';
      if (![11, 14].includes(doc.length)) throw pdvError('Informe o CPF ou CNPJ do cliente (vai na nota de devolução).', 'RETURN_DOC_REQUIRED', 400);
      if (!data.customer_name || data.customer_name.length < 2) throw pdvError('Informe o nome do cliente.', 'RETURN_NAME_REQUIRED', 400);
    }
    try {
      const { rows } = await pool.query(
        `INSERT INTO ${TB_RETURNS} (return_uuid, sale_id, sale_uuid, session_id, terminal, operator_id, operator_name, authorized_by,
                                    customer_name, customer_doc, reason, refund_method, restock, items, total, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15, 'PROCESSANDO')
         RETURNING *`,
        [data.return_uuid, String(sale.sale_id), sale.pdv_uuid, Number(payload?.session_id) || null,
          cleanText(payload?.terminal, 40) || user.terminal || null, user.pdv_user_id, user.full_name, authorizedBy,
          data.customer_name, data.customer_doc, data.reason, data.refund_method, data.restock, JSON.stringify(data.items), data.total],
      );
      ret = rows[0];
    } catch (error) {
      if (error.code !== '23505') throw error;
      const { rows } = await pool.query(`SELECT * FROM ${TB_RETURNS} WHERE return_uuid = $1`, [uuid]);
      ret = rows[0];
    }
  } else if (ret.status === 'ERRO') {
    // Tentar de novo a mesma devolução (ex.: dado fiscal corrigido no ERP)
    const { rows } = await pool.query(`UPDATE ${TB_RETURNS}
          SET status = 'PROCESSANDO', message = NULL, nfe_key = NULL, nfe_number = NULL, nfe_series = NULL, nfe_protocol = NULL, nfe_pdf_url = NULL
        WHERE return_id = $1 RETURNING *`, [ret.return_id]);
    ret = rows[0];
  }

  // Uma devolução por vez para a mesma venda (dois cliques, dois caixas)
  const lockClient = await pool.connect();
  try {
    const { rows: lock } = await lockClient.query(`SELECT pg_try_advisory_lock(hashtext('pdvReturns'), $1::int) AS ok`, [ret.return_id]);
    if (!lock[0].ok) return { ret: returnView(ret), busy: true };
    try {
      if (!nonFiscal && ret.status !== 'AUTORIZADA') {
        try {
          ret = await issueReturnNfe(ret, sale);
        } catch (error) {
          ret = await saveNfe(ret.return_id, null, 'ERRO', error.message);
        }
      }
      if (nonFiscal || ret.status === 'AUTORIZADA') ret = await finishReturn(ret, sale, user);
      return { ret: returnView(ret), duplicated: false };
    } finally {
      await lockClient.query(`SELECT pg_advisory_unlock(hashtext('pdvReturns'), $1::int)`, [ret.return_id]);
    }
  } finally {
    lockClient.release();
  }
}

/** Itens da venda com o que ainda pode ser devolvido (tela de devolução do caixa). */
export async function getReturnable(salePdvUuid) {
  const sale = await loadSale(pool, salePdvUuid);
  if (!sale) throw pdvError('Venda não encontrada.', 'SALE_NOT_FOUND', 404);
  const items = netItems(sale, await loadItems(pool, sale.sale_id));
  const already = await returnedByItem(pool, sale.sale_id);
  const { rows: returns } = await pool.query(
    `SELECT * FROM ${TB_RETURNS} WHERE sale_id = $1 ORDER BY return_id`,
    [String(sale.sale_id)],
  );
  return {
    sale: {
      sale_id: sale.sale_id, pdv_uuid: sale.pdv_uuid, status: sale.status, total: Number(sale.total || 0),
      customer_name: sale.customer_name, customer_doc: sale.customer_doc, payments: sale.payments,
      nfce_status: sale.nfce_status, nfce_number: sale.nfce_number, nfce_series: sale.nfce_series, nfce_key: sale.nfce_key,
      nfce_authorized_at: sale.nfce_authorized_at, returned_total: Number(sale.returned_total || 0),
      stock_status: sale.stock_status,
    },
    items: items.map((it) => ({
      item_number: Number(it.item_number), product_code: it.product_code, description: it.description, unit: it.unit,
      grade_name: it.grade_name, quantity: it.quantity, unit_price: it.unit_price, net_total: it.net_total,
      returned: already.get(Number(it.item_number)) || 0,
      left: toQty(it.quantity - (already.get(Number(it.item_number)) || 0)),
    })),
    returns: returns.map(returnView),
  };
}
