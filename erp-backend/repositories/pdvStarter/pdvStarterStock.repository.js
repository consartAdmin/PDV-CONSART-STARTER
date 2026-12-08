// ╔════════════════════════════════════════════════════════════════════╗
// ║ pdvStarterStock.repository.js — Baixa de estoque da venda do caixa  ║
// ║ Respeita o modo do ERP (simples ou por lote, lotes em ordem FEFO)   ║
// ╚════════════════════════════════════════════════════════════════════╝

import * as productsStockManager from '../productsStock/productsStock.manager.js';

async function loadStockRow(client, productCode) {
  const { rows } = await client.query(
    `SELECT p.product_stock_id, COALESCE(ps.stock_qty, 0)::float AS stock_qty
       FROM public.products p
       LEFT JOIN public."productsStock" ps ON ps.product_stock_id = p.product_stock_id
      WHERE p.product_code = $1
      LIMIT 1`,
    [productCode],
  );
  return rows[0] || null;
}

async function currentQty(client, productStockId) {
  const { rows } = await client.query(
    `SELECT COALESCE(stock_qty, 0)::float AS stock_qty FROM public."productsStock" WHERE product_stock_id = $1`,
    [productStockId],
  );
  return Number(rows[0]?.stock_qty || 0);
}

/*
 * Lotes com saldo em ordem FEFO. O que faltar não é baixado (os lotes têm
 * CHECK qty_on_hand >= 0): a venda fica com stock_status = 'PARCIAL' e a
 * quantidade sem lote em stock_details, para conferência no ERP.
 */
async function consumeFromLots(client, productStockId, qty, options, productGradeId = null) {
  // Com grade: só os lotes da grade escolhida no caixa
  const lots = await productsStockManager.listLotsFefo(productStockId, productGradeId || null, options);
  const used = [];
  let remaining = qty;

  for (const lot of lots) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, Number(lot.qty_available || 0));
    if (take <= 0) continue;
    await productsStockManager.consumeLot({ lot_id: lot.lot_id, qty: take }, { ...options, client });
    used.push({ lot_id: lot.lot_id, lot_code: lot.lot_code, qty: take });
    remaining = Math.round((remaining - take) * 1000) / 1000;
  }

  return { used, missing: remaining };
}

async function recordMovement(client, { sale, item, quantity, previous, next, lotCode }) {
  await client.query(
    `INSERT INTO public."productMovements" (
       product_code, movement_type, origin_module, origin_table, origin_id,
       quantity, previous_stock, new_stock, unit, lot_code, notes, metadata
     ) VALUES ($1, 'SAIDA', 'pdvStarter', 'pdvSales', $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [
      item.product_code,
      String(sale.sale_id),
      quantity,
      previous,
      next,
      item.unit || 'UN',
      lotCode,
      `Venda PDV ${sale.terminal || ''} nº ${sale.sale_id}`.trim(),
      JSON.stringify({
        source: 'pdvStarter', pdv_uuid: sale.pdv_uuid, session_id: sale.session_id, user_name: sale.operator_name || null,
        ...(item.grade_id ? { grade_id: item.grade_id } : {}),
        ...(item.product_grade_id ? { product_grade_id: item.product_grade_id } : {}),
      }),
    ],
  );
}

/** Debita o estoque de todos os itens dentro da transação da venda. */
export async function debitSaleStock(client, sale, items) {
  const options = { scopeType: 'GLOBAL', scopeId: 1 };
  const mode = await productsStockManager.resolveProductsStockMode(options);
  const details = [];

  for (const saleItem of items) {
    // Código de barras de caixa/fardo: baixa quantidade × fator da unidade
    const factor = saleItem.unit_factor || 1;
    const item = {
      ...saleItem,
      unit: factor === 1 ? saleItem.unit : 'UN',
      quantity: Math.round(saleItem.quantity * factor * 1000) / 1000,
    };
    const stock = await loadStockRow(client, item.product_code);
    if (!stock?.product_stock_id) {
      details.push({ product_code: item.product_code, status: 'SEM_ESTOQUE_CADASTRADO' });
      continue;
    }

    const previous = await currentQty(client, stock.product_stock_id);

    if (mode.isSimple) {
      await productsStockManager.adjust(stock.product_stock_id, -item.quantity, { ...options, client });
      const next = await currentQty(client, stock.product_stock_id);
      await recordMovement(client, { sale, item, quantity: item.quantity, previous, next, lotCode: null });
      details.push({ product_code: item.product_code, status: 'OK', mode: 'SIMPLE' });
      continue;
    }

    const { used, missing } = await consumeFromLots(client, stock.product_stock_id, item.quantity, options, item.product_grade_id);
    const next = await currentQty(client, stock.product_stock_id);
    const consumed = Math.round((item.quantity - missing) * 1000) / 1000;
    if (consumed > 0) {
      await recordMovement(client, {
        sale,
        item,
        quantity: consumed,
        previous,
        next,
        lotCode: used.map((u) => u.lot_code).filter(Boolean).join(',') || null,
      });
    }
    details.push({
      product_code: item.product_code,
      status: missing > 0 ? 'SEM_LOTE' : 'OK',
      mode: 'WITH_LOT',
      ...(item.product_grade_id ? { product_grade_id: item.product_grade_id, grade: item.grade_name || null } : {}),
      lots: used,
      missing,
    });
  }

  const pending = details.some((d) => d.status !== 'OK');
  return { status: pending ? 'PARCIAL' : 'OK', details };
}

/** Lote (e grade) que a venda usaria: 1º lote FEFO com saldo; sem saldo, o lote mais recente do produto. */
async function suggestedLot(client, productStockId, productGradeId = null) {
  try {
    await client.query('SAVEPOINT pdv_homolog_lot');
    const { rows } = await client.query(
      `SELECT l.lot_code, pg.grade_id
         FROM public."productsStockLots" l
         LEFT JOIN public."productsGrades" pg ON pg.product_grade_id = l.product_grade_id
        WHERE l.product_stock_id = $1 AND (to_jsonb(l)->>'blocked_at') IS NULL
          AND ($2::integer IS NULL OR l.product_grade_id = $2::integer)
        ORDER BY ((l.qty_on_hand - l.qty_reserved) > 0) DESC, l.expires_at NULLS LAST, l.lot_id DESC
        LIMIT 1`,
      [productStockId, productGradeId || null],
    );
    await client.query('RELEASE SAVEPOINT pdv_homolog_lot');
    return rows[0] || null;
  } catch {
    await client.query('ROLLBACK TO SAVEPOINT pdv_homolog_lot').catch(() => {});
    return null;
  }
}

/**
 * NFC-e em homologação: não baixa estoque, mas deixa o registro na aba Registros do produto
 * (movement_type HOMOLOGACAO, saldo antes = depois). Fora das conciliações, que só leem ENTRADA/SAIDA/ajustes.
 * Se o registro falhar, a venda segue (savepoint).
 */
export async function recordHomologationMovements(client, sale, items) {
  for (const saleItem of items) {
    const factor = saleItem.unit_factor || 1;
    const quantity = Math.round(saleItem.quantity * factor * 1000) / 1000;
    try {
      await client.query('SAVEPOINT pdv_homolog_mov');
      const stock = await loadStockRow(client, saleItem.product_code);
      const qty = stock?.product_stock_id ? await currentQty(client, stock.product_stock_id) : null;
      const lot = stock?.product_stock_id ? await suggestedLot(client, stock.product_stock_id, saleItem.product_grade_id) : null;
      await client.query(
        `INSERT INTO public."productMovements" (
           product_code, movement_type, origin_module, origin_table, origin_id,
           quantity, previous_stock, new_stock, unit, lot_code, notes, metadata
         ) VALUES ($1, 'HOMOLOGACAO', 'pdvStarter', 'pdvSales', $2, $3, $4, $4, $5, $6, $7, $8::jsonb)`,
        [
          saleItem.product_code,
          String(sale.sale_id),
          quantity,
          qty,
          factor === 1 ? (saleItem.unit || 'UN') : 'UN',
          lot?.lot_code || null,
          `HOMOLOGAÇÃO: venda PDV ${sale.terminal || ''} nº ${sale.sale_id} (sem baixa de estoque)`.replace(/\s+/g, ' '),
          JSON.stringify({
            source: 'pdvStarter', homologation: true, pdv_uuid: sale.pdv_uuid, session_id: sale.session_id,
            user_name: sale.operator_name || null,
            ...(saleItem.grade_id || lot?.grade_id ? { grade_id: saleItem.grade_id || lot.grade_id } : {}),
          }),
        ],
      );
      await client.query('RELEASE SAVEPOINT pdv_homolog_mov');
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT pdv_homolog_mov').catch(() => {});
      console.warn('[pdvStarterStock] Registro de homologação não gravado:', saleItem.product_code, error.message);
    }
  }
}
