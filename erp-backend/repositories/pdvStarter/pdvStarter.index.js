// ╔════════════════════════════════════════════════════════════════════╗
// ║ pdvStarter.index.js — ponto de entrada do módulo                    ║
// ╚════════════════════════════════════════════════════════════════════╝

export { ensureSchema } from './pdvStarterSchema.repository.js';
export { listCatalog } from './pdvStarterCatalog.repository.js';
export { searchCustomers } from './pdvStarterCustomers.repository.js';
export { getPriceTablesInfo } from './pdvStarterPrices.repository.js';
export { createSavedReceipt, receiptStatus } from './pdvStarterReceipts.repository.js';
export { upsertSavedSale } from './pdvStarterSavedSales.repository.js';
export {
  getOpenSession,
  getSession,
  getLastClosed,
  openSession,
  addMovement,
  getSummary,
  closeSession,
} from './pdvStarterCash.repository.js';
export { createSale, listSales, findSaleByUuid } from './pdvStarterSales.repository.js';
export { isNfceEnabled, emitSaleNfce, nfceView, getIssuerForReceipt } from './pdvStarterNfce.repository.js';
export { cancelSale, createReturn, getReturnable } from './pdvStarterReturns.repository.js';
export { PAYMENT_METHODS, NFCE_NON_FISCAL, NFCE_CANCEL_MINUTES } from './pdvStarter.constants.js';
