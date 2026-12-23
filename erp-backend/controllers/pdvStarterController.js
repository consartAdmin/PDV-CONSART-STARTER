/* ╔══════════════════════════════════════════════════════════════════════╗
   ║ pdvStarterController.js — API do caixa Consart Starter (Windows)    ║
   ║ CONSART ERP                                                          ║
   ╚══════════════════════════════════════════════════════════════════════╝ */

'use strict';

import {
  ensureSchema,
  listCatalog,
  searchCustomers,
  getPriceTablesInfo,
  createSavedReceipt,
  receiptStatus,
  upsertSavedSale,
  getOpenSession,
  getLastClosed,
  openSession,
  addMovement,
  getSummary,
  closeSession,
  createSale,
  listSales,
  findSaleByUuid,
  isNfceEnabled,
  emitSaleNfce,
  nfceView,
  getIssuerForReceipt,
  cancelSale,
  createReturn,
  getReturnable,
  PAYMENT_METHODS,
  NFCE_NON_FISCAL,
  NFCE_CANCEL_MINUTES,
} from '../repositories/pdvStarter/pdvStarter.index.js';
import { verifyCredentials, list as listPdvLogins } from '../repositories/pdv_logins/pdv_logins.index.js';
import { signPdvToken } from '../middleware/requirePdvAuth.js';

ensureSchema()
  .then(() => console.log('[pdvStarterController] Tabelas do PDV verificadas.'))
  .catch((error) => console.error('[pdvStarterController] Erro ao verificar tabelas:', error));

function parseId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function sendError(res, error) {
  const status = error?.statusCode || 500;
  if (status >= 500) console.error('[pdvStarterController]', error);
  return res.status(status).json({
    success: false,
    error: error?.code || 'INTERNAL_ERROR',
    // O caixa mostra esta mensagem na tela: no erro interno vai o motivo também, para o suporte saber o que houve
    message: status >= 500 ? `Erro interno no servidor: ${String(error?.message || 'sem descrição').slice(0, 300)}` : error.message,
    details: error?.details,
  });
}

// POST /api/pdv/auth/login
export async function login(req, res) {
  const { username, password, terminal } = req.body ?? {};
  if (!username || !password) {
    return res.status(400).json({ success: false, message: 'Informe usuário e senha.' });
  }
  try {
    const user = await verifyCredentials(username, password);
    if (!user) return res.status(401).json({ success: false, message: 'Usuário ou senha inválidos.' });
    const term = String(terminal || 'CAIXA-01').trim().slice(0, 40);
    return res.json({ success: true, token: signPdvToken(user, term), user });
  } catch (error) {
    return sendError(res, error);
  }
}

// GET /api/pdv/usuarios — usuários ativos do PDV, para escolher de quem é o limite de desconto (PDV 1.23.0+)
export async function getUsers(req, res) {
  if (String(req.pdvUser?.role || '').toLowerCase() !== 'admin') {
    return res.status(403).json({ success: false, error: 'ADMIN_ONLY', message: 'Só o administrador vê os usuários do PDV.' });
  }
  try {
    const { data } = await listPdvLogins({ active: true, limit: 200 });
    return res.json({ success: true, data: data.map(({ username, full_name, role }) => ({ username, full_name, role })) });
  } catch (error) {
    return sendError(res, error);
  }
}

// GET /api/pdv/config
export async function getConfig(req, res) {
  const enabled = isNfceEnabled();
  let issuer = null;
  if (enabled) issuer = await getIssuerForReceipt().catch(() => null);
  const prices = await getPriceTablesInfo().catch(() => ({ enabled: false }));
  return res.json({
    success: true,
    data: {
      company: process.env.PDV_COMPANY_NAME || process.env.DB_NAME || 'BH3',
      payment_methods: PAYMENT_METHODS,
      server_time: new Date().toISOString(),
      nfce: { enabled, issuer },
      // O caixa só mostra o botão "Cupom sem valor fiscal" quando o ERP anuncia este recurso
      // cancel/returns: botões Cancelar e Devolução na tela Vendas do caixa (PDV 1.14.0+)
      // price_tables: preços pela tabela do cliente (PDV 1.18.0+; catálogo traz `prices`)
      features: { non_fiscal: true, customers: true, cancel: true, returns: true, price_tables: Boolean(prices.enabled) },
      cancel_minutes: NFCE_CANCEL_MINUTES,
    },
  });
}

// Espera a NFC-e até este limite; depois responde e a emissão segue no servidor
const NFCE_WAIT_MS = Number(process.env.PDV_NFCE_WAIT_MS || 40000);

async function emitWithLimit(sale) {
  if (!isNfceEnabled() || !sale || ['AUTORIZADA', 'CANCELADA', NFCE_NON_FISCAL].includes(sale.nfce_status)) return sale;
  const emission = emitSaleNfce(sale.sale_id).catch((error) => {
    console.error('[pdvStarterController] NFC-e:', error);
    return { ...sale, nfce_status: sale.nfce_status || 'PENDENTE', nfce_message: `Erro no ERP ao emitir a NFC-e: ${error?.message || 'sem descrição'}. Tente Retransmitir.` };
  });
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NFCE_WAIT_MS));
  return (await Promise.race([emission, timeout])) || { ...sale, nfce_status: 'PROCESSANDO', nfce_message: 'SEFAZ demorando a responder. Consulte a NFC-e em instantes.' };
}

// GET /api/pdv/catalogo?limit=&offset=
export async function getCatalog(req, res) {
  try {
    const data = await listCatalog({ limit: req.query.limit, offset: req.query.offset });
    return res.json({ success: true, ...data });
  } catch (error) {
    return sendError(res, error);
  }
}

// GET /api/pdv/clientes?q=  — busca de clientes (nome, fantasia, CPF/CNPJ ou código)
export async function getCustomers(req, res) {
  try {
    return res.json({ success: true, data: await searchCustomers({ q: req.query.q, limit: req.query.limit }) });
  } catch (error) {
    return sendError(res, error);
  }
}

/* Endereço público do ERP para montar o link (X-Forwarded-* + APP_BASE_PATH; PDV_PUBLIC_URL fixa tudo). */
function publicBase(req) {
  const fixed = String(process.env.PDV_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (fixed) return fixed;
  const proto = String(req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  const host = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  // Atrás do gateway (erp.consart.com.br/<empresa>) o app roda com APP_BASE_PATH=/<empresa>:
  // sem o prefixo, o link cairia no ERP padrão do gateway (outra empresa).
  const raw = String(process.env.APP_BASE_PATH || '').trim().replace(/\/+$/, '');
  const base = raw && !raw.startsWith('/') ? `/${raw}` : raw;
  return `${proto}://${host}${base}`;
}

// POST /api/pdv/vendas-salvas/comprovantes  { parked }  — gera o link do comprovante desta versão
export async function postSavedReceipt(req, res) {
  try {
    const parked = req.body?.parked;
    const data = await createSavedReceipt(parked, {
      user: req.pdvUser,
      terminal: parked?.terminal || req.pdvUser?.terminal,
      storeName: req.body?.store_name || process.env.PDV_COMPANY_NAME || process.env.DB_NAME || '',
    });
    return res.status(201).json({ success: true, data: { ...data, url: `${publicBase(req)}/api/pdv/r/${data.token}` } });
  } catch (error) {
    return sendError(res, error);
  }
}

// GET /api/pdv/vendas-salvas/comprovantes/status?tokens=a,b
export async function getSavedReceiptStatus(req, res) {
  try {
    const tokens = String(req.query.tokens || '').split(',');
    return res.json({ success: true, data: await receiptStatus(tokens) });
  } catch (error) {
    return sendError(res, error);
  }
}

// PUT /api/pdv/vendas-salvas/:id  { parked, status: ABERTA|CONCLUIDA|EXCLUIDA, sale_uuid }
// O caixa envia a versão atual de cada venda salva (tela "Controle do PDV" do ERP)
export async function putSavedSale(req, res) {
  try {
    const data = await upsertSavedSale(req.params.id, req.body ?? {}, req.pdvUser);
    return res.json({ success: true, data });
  } catch (error) {
    return sendError(res, error);
  }
}

// GET /api/pdv/caixa/atual?terminal=
export async function getCurrentSession(req, res) {
  try {
    const terminal = String(req.query.terminal || req.pdvUser.terminal);
    const [session, lastClosed] = await Promise.all([getOpenSession(terminal), getLastClosed(terminal)]);
    return res.json({ success: true, data: { session, last_closed: lastClosed } });
  } catch (error) {
    return sendError(res, error);
  }
}

// POST /api/pdv/caixa/abrir
export async function openCash(req, res) {
  try {
    const { terminal, opening_amount: openingAmount, notes } = req.body ?? {};
    const result = await openSession({
      terminal: String(terminal || req.pdvUser.terminal),
      user: req.pdvUser,
      openingAmount,
      notes,
    });
    return res.status(result.alreadyOpen ? 200 : 201).json({ success: true, data: result });
  } catch (error) {
    return sendError(res, error);
  }
}

// POST /api/pdv/caixa/:id/movimentos
export async function createCashMovement(req, res) {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, message: 'Caixa inválido.' });
  try {
    const { type, amount, reason } = req.body ?? {};
    const data = await addMovement(id, { type, amount, reason, user: req.pdvUser });
    return res.status(201).json({ success: true, data });
  } catch (error) {
    return sendError(res, error);
  }
}

// GET /api/pdv/caixa/:id/resumo
export async function getCashSummary(req, res) {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, message: 'Caixa inválido.' });
  try {
    return res.json({ success: true, data: await getSummary(id) });
  } catch (error) {
    return sendError(res, error);
  }
}

// POST /api/pdv/caixa/:id/fechar
export async function closeCash(req, res) {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, message: 'Caixa inválido.' });
  try {
    const { counted, notes } = req.body ?? {};
    return res.json({ success: true, data: await closeSession(id, { counted, notes, user: req.pdvUser }) });
  } catch (error) {
    return sendError(res, error);
  }
}

// POST /api/pdv/vendas
export async function postSale(req, res) {
  try {
    const result = await createSale(req.body ?? {}, req.pdvUser);
    const sale = await emitWithLimit(result.sale);
    return res.status(result.duplicated ? 200 : 201).json({
      success: true,
      duplicated: result.duplicated,
      sale,
      nfce: isNfceEnabled() ? nfceView(sale) : null,
    });
  } catch (error) {
    return sendError(res, error);
  }
}

// GET /api/pdv/vendas?session_id=&limit=
export async function getSales(req, res) {
  try {
    const data = await listSales({ sessionId: req.query.session_id, limit: req.query.limit });
    return res.json({ success: true, data });
  } catch (error) {
    return sendError(res, error);
  }
}

// GET /api/pdv/vendas/:uuid/nfce — situação da NFC-e (com QR Code para imprimir)
export async function getSaleNfce(req, res) {
  try {
    const sale = await findSaleByUuid(req.params.uuid);
    if (!sale) return res.status(404).json({ success: false, message: 'Venda não encontrada.' });
    return res.json({ success: true, nfce: nfceView(sale) });
  } catch (error) {
    return sendError(res, error);
  }
}

// POST /api/pdv/vendas/:uuid/nfce — emite (ou consulta de novo) a NFC-e da venda
export async function postSaleNfce(req, res) {
  try {
    if (!isNfceEnabled()) return res.status(409).json({ success: false, message: 'NFC-e desligada neste ERP.' });
    const sale = await findSaleByUuid(req.params.uuid);
    if (!sale) return res.status(404).json({ success: false, message: 'Venda não encontrada.' });
    if (sale.nfce_status === NFCE_NON_FISCAL) return res.status(409).json({ success: false, message: 'Venda concluída com cupom sem valor fiscal: não emite NFC-e.' });
    const updated = await emitWithLimit(sale);
    return res.json({ success: true, nfce: nfceView(updated) });
  } catch (error) {
    return sendError(res, error);
  }
}

// POST /api/pdv/vendas/:uuid/cancelar  { reason, restock } — cancela a venda (e a NFC-e na SEFAZ)
export async function postCancelSale(req, res) {
  try {
    const data = await cancelSale(req.params.uuid, req.body ?? {}, req.pdvUser);
    return res.json({ success: true, data: { ...data, nfce: nfceView(data.sale) } });
  } catch (error) {
    return sendError(res, error);
  }
}

// GET /api/pdv/vendas/:uuid/devolucoes — itens que ainda podem voltar e devoluções feitas
export async function getSaleReturns(req, res) {
  try {
    return res.json({ success: true, data: await getReturnable(req.params.uuid) });
  } catch (error) {
    return sendError(res, error);
  }
}

// POST /api/pdv/vendas/:uuid/devolucoes  { return_uuid, items:[{item_number, quantity}], customer_name, customer_doc,
//   reason, refund_method, restock, session_id, terminal, authorizer:{username,password} }
export async function postSaleReturn(req, res) {
  try {
    const { ret, duplicated, busy } = await createReturn(req.params.uuid, req.body ?? {}, req.pdvUser);
    const status = ret.status === 'CONCLUIDA' ? (duplicated ? 200 : 201) : ret.status === 'ERRO' ? 422 : 202;
    return res.status(status).json({
      success: ret.status === 'CONCLUIDA',
      busy: Boolean(busy),
      message: ret.status === 'ERRO' ? ret.message : ret.status === 'CONCLUIDA' ? null : (ret.message || 'SEFAZ processando a nota de devolução. Tente de novo em instantes.'),
      data: ret,
    });
  } catch (error) {
    return sendError(res, error);
  }
}
