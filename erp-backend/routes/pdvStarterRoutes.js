/* ╔══════════════════════════════════════════════════════════════════════╗
   ║ pdvStarterRoutes.js — Rotas do caixa Consart Starter (Windows)      ║
   ║ CONSART ERP                                                          ║
   ╚══════════════════════════════════════════════════════════════════════╝ */

'use strict';

import { Router } from 'express';
import { requirePdvAuth } from '../middleware/requirePdvAuth.js';
import {
  login,
  getUsers,
  getConfig,
  getCatalog,
  getCustomers,
  postSavedReceipt,
  getSavedReceiptStatus,
  putSavedSale,
  getCurrentSession,
  openCash,
  createCashMovement,
  getCashSummary,
  closeCash,
  postSale,
  getSales,
  getSaleNfce,
  postSaleNfce,
  postCancelSale,
  getSaleReturns,
  postSaleReturn,
} from '../controllers/pdvStarterController.js';
import { getSavedReceiptPage, postSavedReceiptConfirm } from '../controllers/pdvSavedReceiptPage.js';

const router = Router();

// POST /api/pdv/auth/login  { username, password, terminal }
router.post('/auth/login', login);

// GET /api/pdv/health
router.get('/health', (req, res) => res.json({ success: true, service: 'pdv-starter' }));

// Comprovante de venda salva — público, aberto pelo cliente com o código do link
// GET /api/pdv/r/:token   ·   POST /api/pdv/r/:token/confirmar
router.get('/r/:token', getSavedReceiptPage);
router.post('/r/:token/confirmar', postSavedReceiptConfirm);

router.use(requirePdvAuth);

// GET /api/pdv/config
router.get('/config', getConfig);

// GET /api/pdv/usuarios — só administrador (Ajustes → Liberações do caixa)
router.get('/usuarios', getUsers);

// GET /api/pdv/catalogo?limit=2000&offset=0
router.get('/catalogo', getCatalog);

// GET /api/pdv/clientes?q=maria  — busca de clientes (Salvar venda)
router.get('/clientes', getCustomers);

// POST /api/pdv/vendas-salvas/comprovantes  { parked, store_name } → { token, url }
router.post('/vendas-salvas/comprovantes', postSavedReceipt);

// GET /api/pdv/vendas-salvas/comprovantes/status?tokens=a,b
router.get('/vendas-salvas/comprovantes/status', getSavedReceiptStatus);

// PUT /api/pdv/vendas-salvas/:id  { parked, status, sale_uuid } — sincroniza a venda salva com o ERP
router.put('/vendas-salvas/:id', putSavedSale);

// GET /api/pdv/caixa/atual?terminal=CAIXA-01
router.get('/caixa/atual', getCurrentSession);

// POST /api/pdv/caixa/abrir  { terminal, opening_amount, notes }
router.post('/caixa/abrir', openCash);

// POST /api/pdv/caixa/:id/movimentos  { type: SANGRIA|SUPRIMENTO, amount, reason }
router.post('/caixa/:id/movimentos', createCashMovement);

// GET /api/pdv/caixa/:id/resumo
router.get('/caixa/:id/resumo', getCashSummary);

// POST /api/pdv/caixa/:id/fechar  { counted: { DINHEIRO: 0, ... }, notes }
router.post('/caixa/:id/fechar', closeCash);

// POST /api/pdv/vendas  (idempotente por pdv_uuid)
router.post('/vendas', postSale);

// GET /api/pdv/vendas?session_id=&limit=
router.get('/vendas', getSales);

// GET /api/pdv/vendas/:uuid/nfce  — situação da NFC-e (com QR Code)
router.get('/vendas/:uuid/nfce', getSaleNfce);

// POST /api/pdv/vendas/:uuid/nfce — emite ou consulta de novo a NFC-e da venda
router.post('/vendas/:uuid/nfce', postSaleNfce);

// POST /api/pdv/vendas/:uuid/cancelar — cancela a venda (NFC-e na SEFAZ até 30 min)
router.post('/vendas/:uuid/cancelar', postCancelSale);

// GET/POST /api/pdv/vendas/:uuid/devolucoes — devolução de mercadoria (NF-e de devolução)
router.get('/vendas/:uuid/devolucoes', getSaleReturns);
router.post('/vendas/:uuid/devolucoes', postSaleReturn);

export default router;
