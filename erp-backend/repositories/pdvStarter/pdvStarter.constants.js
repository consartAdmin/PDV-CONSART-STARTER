// ╔════════════════════════════════════════════════════════════════════╗
// ║ pdvStarter.constants.js — Tabelas do PDV Consart Starter            ║
// ╚════════════════════════════════════════════════════════════════════╝

// Vendas e itens: as mesmas tabelas lidas pelo relatório de vendas PDV,
// painel de NFC-e e dashboard (pdvSalesReport, plugnotasNfceWebhook).
export const TB_SALES = 'public."pdvSales"';
export const TB_SALES_ITEMS = 'public."pdvSalesItems"';

// Caixa (abertura, sangria/suprimento, fechamento)
export const TB_CASH_SESSIONS = 'public."pdvCashSessions"';
export const TB_CASH_MOVEMENTS = 'public."pdvCashMovements"';
export const TB_SAVED_RECEIPTS = 'public."pdvSavedReceipts"';
export const TB_SAVED_SALES = 'public."pdvSavedSales"';
// Devoluções de mercadoria (NF-e de devolução referenciando a NFC-e)
export const TB_RETURNS = 'public."pdvReturns"';

export const ORIGIN = 'CONSART_STARTER';

// nfce_status das vendas concluídas com "Cupom sem valor fiscal" (nunca emitem NFC-e)
export const NFCE_NON_FISCAL = 'SEM_VALOR_FISCAL';

export const PAYMENT_METHODS = Object.freeze([
  { code: 'DINHEIRO', label: 'Dinheiro' },
  { code: 'PIX', label: 'PIX' },
  { code: 'DEBITO', label: 'Cartão de débito' },
  { code: 'CREDITO', label: 'Cartão de crédito' },
  { code: 'OUTROS', label: 'Crediário / Outros' },
]);

export const PAYMENT_CODES = new Set(PAYMENT_METHODS.map((m) => m.code));

export const CASH_MOVEMENT_TYPES = new Set(['SANGRIA', 'SUPRIMENTO']);

// Saídas do caixa gravadas pelo ERP: estorno de venda cancelada (caixa já fechado) e devolução ao cliente.
// payment_method diz de qual forma de pagamento o valor sai no fechamento.
export const REFUND_MOVEMENT_TYPES = new Set(['ESTORNO', 'DEVOLUCAO']);

// Formas de devolver o dinheiro na devolução (VALE_TROCA não sai do caixa: vira crédito do cliente)
export const REFUND_METHODS = new Set(['DINHEIRO', 'PIX', 'DEBITO', 'CREDITO', 'OUTROS', 'VALE_TROCA']);

// Prazo da SEFAZ para cancelar a NFC-e (minutos depois da autorização)
export const NFCE_CANCEL_MINUTES = 30;

// Perfis que autorizam devolução (o operador comum precisa da senha de um deles)
export const RETURN_AUTH_ROLES = new Set(['supervisor', 'admin']);
