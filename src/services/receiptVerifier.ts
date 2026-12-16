// Public receipt verification.
//
// The implementation lives in ./receipt so each provider has one small, testable
// file. This module keeps the original import path used by the API routes.

export type {
  ReceiptOutcome,
  ReceiptCheck,
  ParsedReceipt,
  VerifyOptions
} from './receipt/types';
export {
  extractReference,
  extractReceiptUrl,
  referenceFromUrl,
  isValidReference
} from './receipt/reference';
export { checkReceipt, numberMatches, nameMatches } from './receipt/verify';
