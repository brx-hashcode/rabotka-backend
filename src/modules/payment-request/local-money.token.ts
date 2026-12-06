/**
 * PaymentRequestService under a string token, for the services its own file
 * imports (WhatsAppService): they resolve it through ModuleRef with a
 * type-only import, which keeps the two files out of an import cycle.
 */
export const LOCAL_MONEY = 'LOCAL_MONEY';
