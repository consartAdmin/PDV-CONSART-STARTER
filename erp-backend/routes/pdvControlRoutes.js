/* ╔══════════════════════════════════════════════════════════════════════╗
   ║ pdvControlRoutes.js — Controle do PDV (tela do ERP, login do ERP)   ║
   ╚══════════════════════════════════════════════════════════════════════╝ */

'use strict';

import { Router } from 'express';
import { requireAuth } from '../middleware/authMiddleware.js';
import {
  getSessions,
  getSessionDetail,
  getSavedSales,
  getSavedSaleDetail,
  getOccurrences,
  deleteReceipt,
} from '../controllers/pdvControlController.js';

const router = Router();

// Dados de clientes (CPF, assinatura): só com login do ERP
router.use(requireAuth);

router.get('/caixas', getSessions);
router.get('/caixas/:id', getSessionDetail);
router.get('/vendas-salvas', getSavedSales);
router.get('/vendas-salvas/:id', getSavedSaleDetail);
router.get('/ocorrencias', getOccurrences);
router.delete('/comprovantes/:token', deleteReceipt);

export default router;
