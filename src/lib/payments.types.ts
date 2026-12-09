import type { PaymentMethodKey } from "./catalog";

export const INVOICE_STATUS_KEYS = [
  "pending",
  "confirming",
  "confirmed",
  "expired",
  "failed",
  "late_payment",
  "manual_review",
  "rejected",
] as const;

export type PaymentInvoiceStatus = (typeof INVOICE_STATUS_KEYS)[number];

export type PaymentGatewayMode = "awaiting_configuration" | "sandbox" | "live" | "sandbox_test";

export type WalletAddressMap = Partial<Record<PaymentMethodKey, string>>;

export type CheckoutModeSetting = "auto" | "sandbox_test";

export type MerchantWalletConfig = {
  addresses: WalletAddressMap;
  liveApproved: boolean;
  checkoutMode: CheckoutModeSetting;
  updatedAt: string | null;
  updatedBy: string | null;
};

export type LiveRateEntry = {
  currency: PaymentMethodKey;
  usdPrice: number;
  source: string;
  updatedAt: string;
};

export type ChainWatcherStatus = {
  network: string;
  transport: "websocket" | "rpc-stream";
  connected: boolean;
  activeInvoices: number;
  lastEventAt: string | null;
  lastError: string | null;
};

export type PaymentGatewayConfigStatus = {
  provider: string;
  providerLabel: string;
  mode: PaymentGatewayMode;
  configured: boolean;
  liveApproved: boolean;
  missingRequirements: string[];
  activeCurrencies: PaymentMethodKey[];
  wsPriceFeed: {
    connected: boolean;
    source: string;
    lastUpdateAt: string | null;
  };
  supportedMethods: {
    key: PaymentMethodKey;
    label: string;
    network: string;
    providerTicker: string;
    walletConfigured: boolean;
    liveRateUsd: number | null;
  }[];
};

export type PaymentAuditAction =
  | "invoice_created"
  | "tx_submitted"
  | "webhook_received"
  | "webhook_signature_rejected"
  | "ws_chain_event"
  | "verification_checked"
  | "duplicate_tx_rejected"
  | "rejected_before_created"
  | "marked_late_payment"
  | "marked_manual_review"
  | "payment_confirming"
  | "payment_confirmed"
  | "payment_expired"
  | "payment_failed"
  | "admin_review_approved"
  | "admin_review_rejected"
  | "wallet_config_updated"
  | "test_payment_simulated"
  | "withdrawal_requested"
  | "withdrawal_completed"
  | "withdrawal_failed";

export type PaymentAuditLogRecord = {
  id: string;
  invoiceId: string;
  orderNumber: string;
  action: PaymentAuditAction;
  actor: string;
  statusAfter: PaymentInvoiceStatus | null;
  txId: string | null;
  note: string;
  timestamp: string;
  details?: Record<string, string | number | boolean | null>;
};

export type PaymentInvoiceRecord = {
  invoiceId: string;
  orderId: string | null;
  orderNumber: string;
  userId: string;
  customerEmail: string;
  provider: string;
  providerPaymentId: string;
  currency: PaymentMethodKey;
  network: string;
  expectedUsd: number;
  expectedAmount: string;
  receivedAmount: string | null;
  payAddress: string;
  payUri: string | null;
  txId: string | null;
  status: PaymentInvoiceStatus;
  createdAt: string;
  expiresAt: string;
  transactionTimestamp: string | null;
  firstSeenAt: string | null;
  verifiedAt: string | null;
  confirmedAt: string | null;
  verificationReason: string | null;
  reviewRequired: boolean;
  blockchainConfirmations: number | null;
  blockchainSource: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  isTest?: boolean;
  updatedAt: string;
};

export type WithdrawalStatus = "pending" | "processing" | "completed" | "failed";

export type WithdrawalRecord = {
  withdrawalId: string;
  currency: PaymentMethodKey;
  network: string;
  amountCrypto: number;
  amountUsdAtRequest: number;
  destinationAddress: string;
  status: WithdrawalStatus;
  provider: string;
  providerPayoutId: string | null;
  txId: string | null;
  isTest: boolean;
  requestedBy: string;
  note: string | null;
  createdAt: string;
  completedAt: string | null;
};

export type CurrencyBalanceSummary = {
  currency: PaymentMethodKey;
  label: string;
  network: string;
  confirmedTotal: number;
  withdrawnTotal: number;
  pendingWithdrawal: number;
  availableBalance: number;
  availableUsd: number;
};

export function invoiceStatusLabel(status: string): string {
  switch (status) {
    case "pending":
      return "Pending";
    case "confirming":
      return "Confirming";
    case "confirmed":
      return "Confirmed";
    case "expired":
      return "Expired";
    case "failed":
      return "Failed";
    case "late_payment":
      return "Late Payment (Review)";
    case "manual_review":
      return "Manual Review";
    case "rejected":
      return "Rejected";
    case "refunded":
      return "Refunded";
    default:
      return status;
  }
}

export function invoiceStatusTone(status: string): "muted" | "ok" | "warn" | "off" {
  switch (status) {
    case "confirmed":
      return "ok";
    case "pending":
    case "confirming":
    case "late_payment":
    case "manual_review":
      return "warn";
    case "expired":
    case "failed":
    case "rejected":
    case "refunded":
      return "off";
    default:
      return "muted";
  }
}
