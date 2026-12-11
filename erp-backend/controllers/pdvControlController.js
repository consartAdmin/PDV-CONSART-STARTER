/* ╔══════════════════════════════════════════════════════════════════════╗
   ║ pdvControlController.js — Controle do PDV (tela do ERP)             ║
   ╚══════════════════════════════════════════════════════════════════════╝ */

'use strict';

import {
  listSessions,
  sessionDetail,
  listSavedSales,
  savedSaleDetail,
  listOccurrences,
} from '../repositories/pdvControl/pdvControl.repository.js';
import { deletePendingReceipt } from '../repositories/pdvStarter/pdvStarterReceipts.repository.js';

function sendError(res, error) {
  const status = error?.statusCode || 500;
  if (status >= 500) console.error('[pdvControlController]', error);
  return res.status(status).json({ success: false, error: error?.code || 'INTERNAL_ERROR', message: status >= 500 ? 'Erro interno no servidor.' : error.message });
}

const wrap = (fn) => async (req, res) => {
  try {
    const data = await fn(req);
    if (data === null) return res.status(404).json({ success: false, message: 'Não encontrado.' });
    return res.json({ success: true, data });
  } catch (error) {
    return sendError(res, error);
  }
};

// GET /api/pdv-control/caixas?from=&to=&terminal=&status=
export const getSessions = wrap((req) => listSessions(req.query));

// GET /api/pdv-control/caixas/:id
export const getSessionDetail = wrap((req) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!(id > 0)) return null;
  return sessionDetail(id);
});

// GET /api/pdv-control/vendas-salvas?status=ABERTA|CONCLUIDA|EXCLUIDA|TODAS&q=&from=&to=
export const getSavedSales = wrap((req) => listSavedSales(req.query));

// GET /api/pdv-control/vendas-salvas/:id — comprovante de produtos retirados + confirmações
export const getSavedSaleDetail = wrap((req) => savedSaleDetail(String(req.params.id || '').slice(0, 64)));

// GET /api/pdv-control/ocorrencias?from=&to=&type=CANCELADA|SEM_VALOR_FISCAL|TODOS&terminal=
export const getOccurrences = wrap((req) => listOccurrences(req.query));

// DELETE /api/pdv-control/comprovantes/:token — exclui link pendente (sem confirmação do cliente)
export const deleteReceipt = wrap((req) => deletePendingReceipt(String(req.params.token || ''), req.user));
