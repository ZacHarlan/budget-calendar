/**
 * Service facade over the repository (db) layer — which is an HTTP client
 * for the local API server; all data lives in Postgres.
 *
 * The dependency rule is components → hooks → services → db: hooks must
 * never import src/db directly (architecture-tested), so every persisted
 * operation the UI needs is surfaced here.
 */

export { listAccounts, createAccount, updateAccount, deleteAccount } from '../db/accountRepo';

export {
  listTransactionsThrough,
  createTransaction,
  updateTransaction,
  deleteTransaction,
  listCategories,
  searchTransactions,
  listTransactionsByCategory,
} from '../db/transactionRepo';

export {
  listRules,
  createRule,
  createRules,
  updateRule,
  deleteRule,
  listExceptions,
  putException,
} from '../db/recurringRepo';

export { getSettings, saveSettings } from '../db/settingsRepo';
export { getBackupStatus, backupDownloadUrl, restoreBackup } from '../db/backupRepo';
export { getAttention } from '../db/attentionRepo';

export { getSimplefinStatus, fetchSimplefinPreview, syncSimplefin, waitForCategorizing, connectBank, disconnectBank } from '../db/simplefinRepo';

export { getAlertStatus, saveGmailAppPassword, sendBudgetTestEmail, sendTestAlert, startGmailConnect, disconnectGmail } from '../db/alertsRepo';

export { getAiStatus, getAiSummary, getLatestAiReports, listAiModels, getAiPrompts, saveAiPrompts, startAiReport, applyAiCategories, correctAiCategory, saveAiConnection, removeAiConnection } from '../db/aiRepo';
export type { AiConnectionStatus } from '../db/aiRepo';

export { listChats, createChat, getChat, askChat, deleteChat, getChatConfig, getChatSuggestions } from '../db/chatRepo';
export { getCalMedia, uploadCalMedia, removeCalMedia, removeAllCalMedia, calMediaUrl, getCalToday, markCelebrationSeen } from '../db/calRepo';
export { getAbout, getDiagnostics, getDesktop, setOpenAtLogin, type AboutInfo, type DesktopInfo } from '../db/aboutRepo';

export { previewOfx, importOfx, listImportBatches, removeImportBatches } from '../db/importRepo';

export {
  getReceipts,
  checkReceiptsFolder,
  retryReceipt,
  linkReceipt,
  hideReceipt,
  receiptCandidates,
  receiptImageUrl,
  uploadReceipts,
  updateProduct,
  mergeProducts,
  splitReceiptLine,
  type ReceiptCandidate,
} from '../db/receiptsRepo';
export { previewAmazonImport, importAmazonOrders, listAmazonImports, removeAmazonImports } from '../db/amazonRepo';
export {
  getShopLocalStatus,
  locateShoppingArea,
  refreshShopLocalStores,
  runShopLocal,
  getShopLocalSummary,
  getProductListings,
  getLocalBusinesses,
  getShopLocalTrend,
  setStoreOwnership,
  requestProductLookup,
  getShoppingList,
  getComingUpDeals,
  addToShoppingList,
  markShoppingBought,
  removeFromShoppingList,
  answerShoppingSuggestion,
  setProductFeedback,
  flagListing,
  type LocalBusiness,
} from '../db/shopLocalRepo';

export { subscribeToDataChanges, subscribeToSettingsChanges } from '../db/changeBus';

/** Which data every request asks for: the user's own, or the demo household. */
export { setDemoData } from '../db/http';
