import type { PaymentMethodKey } from "./catalog";

export type BlockchainLookupResult = {
  foundOnChain: boolean;
  confirmed: boolean;
  confirmations: number | null;
  transactionTimestamp: string | null;
  timestampReliable: boolean;
  destinationMatches: boolean | null;
  amountReceived: number | null;
  networkMatched: boolean;
  source: string;
  error?: string;
};

export type DiscoveredTransfer = {
  txId: string;
  amountReceived: number;
  confirmed: boolean;
  transactionTimestamp: string | null;
  source: string;
};

const HEX_64 = /^[a-fA-F0-9]{64}$/;
const HEX_0X_64 = /^0x[a-fA-F0-9]{64}$/;
const BASE58_TX = /^[1-9A-HJ-NP-Za-km-z]{64,96}$/;

const TRON_USDT_CONTRACT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const ETH_USDC_CONTRACT = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const ERC20_TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const PUBLIC_ETH_RPC = "https://ethereum-rpc.publicnode.com";
const PUBLIC_SOL_RPC = "https://api.mainnet-beta.solana.com";

export function normalizeAndValidateTxId(currency: PaymentMethodKey, rawTxId: string): { ok: true; txId: string } | { ok: false; error: string } {
  const clean = rawTxId.trim();
  if (!clean) return { ok: false, error: "Transaction ID is required." };

  switch (currency) {
    case "BTC":
    case "LTC": {
      const stripped = clean.startsWith("0x") ? clean.slice(2) : clean;
      if (!HEX_64.test(stripped)) {
        return { ok: false, error: `${currency} transaction ID must be a 64-character hexadecimal hash.` };
      }
      return { ok: true, txId: stripped.toLowerCase() };
    }
    case "ETH":
    case "USDC": {
      const normalized = clean.startsWith("0x") ? clean.toLowerCase() : `0x${clean.toLowerCase()}`;
      if (!HEX_0X_64.test(normalized)) {
        return { ok: false, error: `${currency} (ERC-20) transaction hash must be 0x followed by 64 hex characters.` };
      }
      return { ok: true, txId: normalized };
    }
    case "USDT": {
      const stripped = clean.startsWith("0x") ? clean.slice(2) : clean;
      if (!HEX_64.test(stripped)) {
        return { ok: false, error: "USDT (TRC-20) transaction ID must be a 64-character hexadecimal hash." };
      }
      return { ok: true, txId: stripped.toLowerCase() };
    }
    case "SOL": {
      if (!BASE58_TX.test(clean)) {
        return { ok: false, error: "Solana transaction signature must be a valid Base58 signature string." };
      }
      return { ok: true, txId: clean };
    }
  }
}

async function fetchJsonWithTimeout<T>(url: string, init?: RequestInit, timeoutMs = 10_000): Promise<{ ok: boolean; status: number; data: T | null }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) return { ok: false, status: res.status, data: null };
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

function unixSecondsToIso(sec: unknown): string | null {
  const n = typeof sec === "number" ? sec : typeof sec === "string" && /^\d+$/.test(sec) ? Number(sec) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  const d = new Date(n * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function unixMsToIso(ms: unknown): string | null {
  const n = typeof ms === "number" ? ms : typeof ms === "string" && /^\d+$/.test(ms) ? Number(ms) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  const d = new Date(n);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function blockchairTimeToIso(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const iso = raw.includes("T") ? (raw.endsWith("Z") ? raw : `${raw}Z`) : `${raw.replace(" ", "T")}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

async function verifyUtxoChain(
  chain: "bitcoin" | "litecoin",
  primaryBaseUrl: string,
  sourceName: string,
  txId: string,
  expectedAddress: string,
): Promise<BlockchainLookupResult> {
  type EsploraTx = {
    txid?: string;
    status?: { confirmed?: boolean; block_time?: number; block_height?: number };
    vout?: { scriptpubkey_address?: string; value?: number }[];
  };

  const primary = await fetchJsonWithTimeout<EsploraTx>(`${primaryBaseUrl}/api/tx/${encodeURIComponent(txId)}`);
  if (primary.ok && primary.data?.txid) {
    const confirmed = Boolean(primary.data.status?.confirmed);
    const blockTimeIso = unixSecondsToIso(primary.data.status?.block_time);
    const matchingOutputs = (primary.data.vout ?? []).filter(
      (o) => (o.scriptpubkey_address ?? "").toLowerCase() === expectedAddress.toLowerCase(),
    );
    const satoshis = matchingOutputs.reduce((sum, o) => sum + Number(o.value ?? 0), 0);
    return {
      foundOnChain: true,
      confirmed,
      confirmations: confirmed ? 1 : 0,
      transactionTimestamp: blockTimeIso,
      timestampReliable: Boolean(confirmed && blockTimeIso),
      destinationMatches: expectedAddress ? matchingOutputs.length > 0 : null,
      amountReceived: matchingOutputs.length > 0 ? satoshis / 1e8 : null,
      networkMatched: true,
      source: sourceName,
    };
  }

  type BlockchairResp = {
    data?: Record<
      string,
      {
        transaction?: { block_id?: number; time?: string };
        outputs?: { recipient?: string; value?: number }[];
      }
    >;
  };
  const bc = await fetchJsonWithTimeout<BlockchairResp>(
    `https://api.blockchair.com/${chain}/dashboards/transaction/${encodeURIComponent(txId)}`,
  );
  const entry = bc.data?.data?.[txId];
  if (bc.ok && entry?.transaction) {
    const confirmed = Number(entry.transaction.block_id ?? -1) > 0;
    const blockTimeIso = blockchairTimeToIso(entry.transaction.time);
    const matchingOutputs = (entry.outputs ?? []).filter(
      (o) => (o.recipient ?? "").toLowerCase() === expectedAddress.toLowerCase(),
    );
    const satoshis = matchingOutputs.reduce((sum, o) => sum + Number(o.value ?? 0), 0);
    return {
      foundOnChain: true,
      confirmed,
      confirmations: confirmed ? 1 : 0,
      transactionTimestamp: blockTimeIso,
      timestampReliable: Boolean(confirmed && blockTimeIso),
      destinationMatches: expectedAddress ? matchingOutputs.length > 0 : null,
      amountReceived: matchingOutputs.length > 0 ? satoshis / 1e8 : null,
      networkMatched: true,
      source: "blockchair.com",
    };
  }

  return {
    foundOnChain: false,
    confirmed: false,
    confirmations: null,
    transactionTimestamp: null,
    timestampReliable: false,
    destinationMatches: null,
    amountReceived: null,
    networkMatched: true,
    source: sourceName,
    error: primary.status === 404 ? "Transaction not found on blockchain." : "Blockchain explorer lookup unavailable.",
  };
}

async function verifyEthereumOrUsdc(
  currency: "ETH" | "USDC",
  txId: string,
  expectedAddress: string,
): Promise<BlockchainLookupResult> {
  const ethRpcUrl = process.env["ETH_RPC_URL"]?.trim() || PUBLIC_ETH_RPC;

  if (ethRpcUrl.startsWith("https://") || ethRpcUrl.startsWith("http://")) {
    type RpcResp<T> = { result?: T | null };
    const [txRes, receiptRes] = await Promise.all([
      fetchJsonWithTimeout<RpcResp<{ to?: string; value?: string; blockNumber?: string }>>(ethRpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionByHash", params: [txId] }),
      }),
      fetchJsonWithTimeout<
        RpcResp<{ status?: string; blockNumber?: string; logs?: { address?: string; topics?: string[]; data?: string }[] }>
      >(ethRpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "eth_getTransactionReceipt", params: [txId] }),
      }),
    ]);

    const tx = txRes.data?.result;
    const receipt = receiptRes.data?.result;
    if (tx) {
      let blockIso: string | null = null;
      if (tx.blockNumber) {
        const blk = await fetchJsonWithTimeout<RpcResp<{ timestamp?: string }>>(ethRpcUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "eth_getBlockByNumber", params: [tx.blockNumber, false] }),
        });
        const hexTs = blk.data?.result?.timestamp;
        if (hexTs) blockIso = unixSecondsToIso(parseInt(hexTs, 16));
      }

      const confirmed = Boolean(receipt && receipt.status === "0x1");
      if (currency === "ETH") {
        const toMatches = (tx.to ?? "").toLowerCase() === expectedAddress.toLowerCase();
        const wei = tx.value ? BigInt(tx.value) : 0n;
        const ethVal = Number(wei) / 1e18;
        return {
          foundOnChain: true,
          confirmed,
          confirmations: confirmed ? 1 : 0,
          transactionTimestamp: blockIso,
          timestampReliable: Boolean(confirmed && blockIso),
          destinationMatches: expectedAddress ? toMatches : null,
          amountReceived: toMatches ? ethVal : null,
          networkMatched: true,
          source: ethRpcUrl === PUBLIC_ETH_RPC ? "publicnode-eth-rpc" : "ethereum-rpc",
        };
      }

      const expectedTopicAddr = `0x000000000000000000000000${expectedAddress.toLowerCase().replace(/^0x/, "")}`;
      const usdcLog = (receipt?.logs ?? []).find(
        (l) =>
          (l.address ?? "").toLowerCase() === ETH_USDC_CONTRACT &&
          l.topics?.[0]?.toLowerCase() === ERC20_TRANSFER_TOPIC &&
          l.topics?.[2]?.toLowerCase() === expectedTopicAddr,
      );
      const rawUnits = usdcLog?.data ? BigInt(usdcLog.data) : 0n;
      return {
        foundOnChain: true,
        confirmed,
        confirmations: confirmed ? 1 : 0,
        transactionTimestamp: blockIso,
        timestampReliable: Boolean(confirmed && blockIso),
        destinationMatches: expectedAddress ? Boolean(usdcLog) : null,
        amountReceived: usdcLog ? Number(rawUnits) / 1e6 : null,
        networkMatched: true,
        source: ethRpcUrl === PUBLIC_ETH_RPC ? "publicnode-eth-rpc" : "ethereum-rpc",
      };
    }
  }

  // Fallback to public Blockchair Ethereum dashboard API
  type BlockchairEth = {
    data?: Record<
      string,
      {
        transaction?: { block_id?: number; time?: string; recipient?: string; value?: string; failed?: boolean };
      }
    >;
  };
  const bc = await fetchJsonWithTimeout<BlockchairEth>(
    `https://api.blockchair.com/ethereum/dashboards/transaction/${encodeURIComponent(txId)}`,
  );
  const entry = bc.data?.data?.[txId];
  if (bc.ok && entry?.transaction) {
    const confirmed = Number(entry.transaction.block_id ?? -1) > 0 && !entry.transaction.failed;
    const blockIso = blockchairTimeToIso(entry.transaction.time);
    const toMatches =
      currency === "ETH"
        ? (entry.transaction.recipient ?? "").toLowerCase() === expectedAddress.toLowerCase()
        : null;
    const ethVal = currency === "ETH" && entry.transaction.value ? Number(entry.transaction.value) / 1e18 : null;
    return {
      foundOnChain: true,
      confirmed,
      confirmations: confirmed ? 1 : 0,
      transactionTimestamp: blockIso,
      timestampReliable: Boolean(confirmed && blockIso),
      destinationMatches: toMatches,
      amountReceived: toMatches ? ethVal : null,
      networkMatched: true,
      source: "blockchair.com",
    };
  }

  return {
    foundOnChain: false,
    confirmed: false,
    confirmations: null,
    transactionTimestamp: null,
    timestampReliable: false,
    destinationMatches: null,
    amountReceived: null,
    networkMatched: true,
    source: "publicnode-eth-rpc",
    error: "Ethereum transaction not found or RPC unavailable.",
  };
}

async function verifyTronUsdt(txId: string, expectedAddress: string): Promise<BlockchainLookupResult> {
  const tronKey = process.env["TRONGRID_API_KEY"]?.trim();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (tronKey) headers["TRON-PRO-API-KEY"] = tronKey;

  type TronScanTx = {
    hash?: string;
    confirmed?: boolean;
    timestamp?: number;
    contractRet?: string;
    trc20TransferInfo?: { contract_address?: string; to_address?: string; amount_str?: string; decimals?: number }[];
  };
  const ts = await fetchJsonWithTimeout<TronScanTx>(
    `https://apilist.tronscanapi.com/api/transaction-info?hash=${encodeURIComponent(txId)}`,
  );
  if (ts.ok && ts.data?.hash) {
    const confirmed = Boolean(ts.data.confirmed) && (ts.data.contractRet ?? "SUCCESS") === "SUCCESS";
    const blockIso = unixMsToIso(ts.data.timestamp);
    const transfer = (ts.data.trc20TransferInfo ?? []).find(
      (t) => t.contract_address === TRON_USDT_CONTRACT && t.to_address === expectedAddress,
    );
    const decimals = Number(transfer?.decimals ?? 6);
    const amountReceived = transfer?.amount_str ? Number(transfer.amount_str) / 10 ** decimals : null;
    return {
      foundOnChain: true,
      confirmed,
      confirmations: confirmed ? 1 : 0,
      transactionTimestamp: blockIso,
      timestampReliable: Boolean(confirmed && blockIso),
      destinationMatches: expectedAddress && (ts.data.trc20TransferInfo ?? []).length > 0 ? Boolean(transfer) : null,
      amountReceived,
      networkMatched: true,
      source: "tronscanapi.com",
    };
  }

  type TronInfo = {
    id?: string;
    blockNumber?: number;
    blockTimeStamp?: number;
    receipt?: { result?: string };
  };
  const infoRes = await fetchJsonWithTimeout<TronInfo>("https://api.trongrid.io/wallet/gettransactioninfobyid", {
    method: "POST",
    headers,
    body: JSON.stringify({ value: txId }),
  });

  if (infoRes.ok && infoRes.data?.id) {
    const confirmed = Number(infoRes.data.blockNumber ?? 0) > 0 && (infoRes.data.receipt?.result ?? "SUCCESS") === "SUCCESS";
    const blockIso = unixMsToIso(infoRes.data.blockTimeStamp);
    return {
      foundOnChain: true,
      confirmed,
      confirmations: confirmed ? 1 : 0,
      transactionTimestamp: blockIso,
      timestampReliable: Boolean(confirmed && blockIso),
      destinationMatches: null,
      amountReceived: null,
      networkMatched: true,
      source: "trongrid.io",
    };
  }

  return {
    foundOnChain: false,
    confirmed: false,
    confirmations: null,
    transactionTimestamp: null,
    timestampReliable: false,
    destinationMatches: null,
    amountReceived: null,
    networkMatched: true,
    source: "tronscanapi.com",
    error: "TRC-20 transaction not found or Tron explorer unavailable.",
  };
}

async function verifySolana(txId: string, expectedAddress: string): Promise<BlockchainLookupResult> {
  const rpcUrl = process.env["SOLANA_RPC_URL"]?.trim() || PUBLIC_SOL_RPC;
  if (!rpcUrl.startsWith("https://") && !rpcUrl.startsWith("http://")) {
    return {
      foundOnChain: false,
      confirmed: false,
      confirmations: null,
      transactionTimestamp: null,
      timestampReliable: false,
      destinationMatches: null,
      amountReceived: null,
      networkMatched: true,
      source: "solana-rpc",
      error: "Invalid Solana RPC URL configured.",
    };
  }

  type SolTxResp = {
    result?: {
      slot?: number;
      blockTime?: number | null;
      meta?: {
        err?: unknown;
        preBalances?: number[];
        postBalances?: number[];
      };
      transaction?: {
        message?: {
          accountKeys?: ({ pubkey?: string } | string)[];
        };
      };
    } | null;
  };

  const resp = await fetchJsonWithTimeout<SolTxResp>(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getTransaction",
      params: [txId, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }],
    }),
  });

  const tx = resp.data?.result;
  if (resp.ok && tx) {
    const confirmed = tx.meta?.err === null && typeof tx.slot === "number";
    const blockIso = unixSecondsToIso(tx.blockTime);
    const keys = (tx.transaction?.message?.accountKeys ?? []).map((k) => (typeof k === "string" ? k : k.pubkey ?? ""));
    const destIdx = expectedAddress ? keys.indexOf(expectedAddress) : -1;
    let amountSol: number | null = null;
    if (destIdx >= 0 && tx.meta?.preBalances && tx.meta?.postBalances) {
      const deltaLamports = Number(tx.meta.postBalances[destIdx] ?? 0) - Number(tx.meta.preBalances[destIdx] ?? 0);
      if (deltaLamports > 0) amountSol = deltaLamports / 1e9;
    }

    return {
      foundOnChain: true,
      confirmed,
      confirmations: confirmed ? 1 : 0,
      transactionTimestamp: blockIso,
      timestampReliable: Boolean(confirmed && blockIso),
      destinationMatches: expectedAddress ? destIdx >= 0 && (amountSol ?? 0) > 0 : null,
      amountReceived: amountSol,
      networkMatched: true,
      source: "solana-rpc",
    };
  }

  return {
    foundOnChain: false,
    confirmed: false,
    confirmations: null,
    transactionTimestamp: null,
    timestampReliable: false,
    destinationMatches: null,
    amountReceived: null,
    networkMatched: true,
    source: "solana-rpc",
    error: "Solana transaction signature not found or RPC unavailable.",
  };
}

export async function lookupBlockchainTransaction(input: {
  currency: PaymentMethodKey;
  txId: string;
  expectedAddress: string;
}): Promise<BlockchainLookupResult> {
  switch (input.currency) {
    case "BTC":
      return verifyUtxoChain("bitcoin", "https://mempool.space", "mempool.space", input.txId, input.expectedAddress);
    case "LTC":
      return verifyUtxoChain("litecoin", "https://litecoinspace.org", "litecoinspace.org", input.txId, input.expectedAddress);
    case "ETH":
    case "USDC":
      return verifyEthereumOrUsdc(input.currency, input.txId, input.expectedAddress);
    case "USDT":
      return verifyTronUsdt(input.txId, input.expectedAddress);
    case "SOL":
      return verifySolana(input.txId, input.expectedAddress);
  }
}

function amountsMatchClosely(received: number, expected: number): boolean {
  if (!Number.isFinite(received) || !Number.isFinite(expected) || expected <= 0) return false;
  return received >= expected * 0.995 && received <= expected * 1.05;
}

/**
 * Discovers an incoming transfer to the invoice's receive address whose amount and timestamp
 * match this invoice, excluding txIds already bound to other invoices.
 */
export async function findMatchingIncomingTransfer(input: {
  currency: PaymentMethodKey;
  expectedAddress: string;
  expectedAmount: number;
  createdAtIso: string;
  usedTxIds: Set<string>;
}): Promise<DiscoveredTransfer | null> {
  const createdMs = Date.parse(input.createdAtIso);
  if (!Number.isFinite(createdMs)) return null;

  if (input.currency === "BTC" || input.currency === "LTC") {
    const base = input.currency === "BTC" ? "https://mempool.space" : "https://litecoinspace.org";
    const source = input.currency === "BTC" ? "mempool.space" : "litecoinspace.org";
    type EsploraAddrTx = {
      txid?: string;
      status?: { confirmed?: boolean; block_time?: number };
      vout?: { scriptpubkey_address?: string; value?: number }[];
    };
    const res = await fetchJsonWithTimeout<EsploraAddrTx[]>(
      `${base}/api/address/${encodeURIComponent(input.expectedAddress)}/txs`,
    );
    for (const tx of res.data ?? []) {
      const txId = tx.txid?.toLowerCase();
      if (!txId || input.usedTxIds.has(txId)) continue;
      const sats = (tx.vout ?? [])
        .filter((o) => (o.scriptpubkey_address ?? "").toLowerCase() === input.expectedAddress.toLowerCase())
        .reduce((sum, o) => sum + Number(o.value ?? 0), 0);
      const amount = sats / 1e8;
      if (!amountsMatchClosely(amount, input.expectedAmount)) continue;
      const blockIso = unixSecondsToIso(tx.status?.block_time);
      if (blockIso && Date.parse(blockIso) < createdMs) continue;
      return {
        txId,
        amountReceived: amount,
        confirmed: Boolean(tx.status?.confirmed),
        transactionTimestamp: blockIso,
        source,
      };
    }
    return null;
  }

  if (input.currency === "USDT") {
    type TronTrc20Resp = {
      data?: {
        transaction_id?: string;
        block_timestamp?: number;
        to?: string;
        value?: string;
        token_info?: { decimals?: number; address?: string };
      }[];
    };
    const res = await fetchJsonWithTimeout<TronTrc20Resp>(
      `https://api.trongrid.io/v1/accounts/${encodeURIComponent(input.expectedAddress)}/transactions/trc20?only_to=true&limit=20&contract_address=${TRON_USDT_CONTRACT}`,
    );
    for (const tx of res.data?.data ?? []) {
      const txId = tx.transaction_id?.toLowerCase();
      if (!txId || input.usedTxIds.has(txId)) continue;
      if ((tx.to ?? "") !== input.expectedAddress) continue;
      const decimals = Number(tx.token_info?.decimals ?? 6);
      const amount = Number(tx.value ?? 0) / 10 ** decimals;
      if (!amountsMatchClosely(amount, input.expectedAmount)) continue;
      const blockIso = unixMsToIso(tx.block_timestamp);
      if (blockIso && Date.parse(blockIso) < createdMs) continue;
      return {
        txId,
        amountReceived: amount,
        confirmed: Boolean(blockIso),
        transactionTimestamp: blockIso,
        source: "trongrid.io",
      };
    }
    return null;
  }

  if (input.currency === "USDC") {
    const ethRpcUrl = process.env["ETH_RPC_URL"]?.trim() || PUBLIC_ETH_RPC;
    type RpcResp<T> = { result?: T | null };
    const latestRes = await fetchJsonWithTimeout<RpcResp<string>>(ethRpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }),
    });
    const latestBlock = latestRes.data?.result ? parseInt(latestRes.data.result, 16) : 0;
    if (latestBlock > 0) {
      const fromBlock = `0x${Math.max(0, latestBlock - 250).toString(16)}`;
      const paddedDest = `0x000000000000000000000000${input.expectedAddress.toLowerCase().replace(/^0x/, "")}`;
      const logsRes = await fetchJsonWithTimeout<
        RpcResp<{ transactionHash?: string; blockNumber?: string; data?: string }[]>
      >(ethRpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "eth_getLogs",
          params: [
            {
              address: ETH_USDC_CONTRACT,
              fromBlock,
              toBlock: "latest",
              topics: [ERC20_TRANSFER_TOPIC, null, paddedDest],
            },
          ],
        }),
      });
      for (const log of logsRes.data?.result ?? []) {
        const txId = log.transactionHash?.toLowerCase();
        if (!txId || input.usedTxIds.has(txId)) continue;
        const amount = log.data ? Number(BigInt(log.data)) / 1e6 : 0;
        if (!amountsMatchClosely(amount, input.expectedAmount)) continue;
        const details = await verifyEthereumOrUsdc("USDC", txId, input.expectedAddress);
        if (details.transactionTimestamp && Date.parse(details.transactionTimestamp) < createdMs) continue;
        return {
          txId,
          amountReceived: amount,
          confirmed: details.confirmed,
          transactionTimestamp: details.transactionTimestamp,
          source: details.source,
        };
      }
    }
    return null;
  }

  if (input.currency === "SOL") {
    const rpcUrl = process.env["SOLANA_RPC_URL"]?.trim() || PUBLIC_SOL_RPC;
    type SigResp = { result?: { signature?: string; blockTime?: number | null; err?: unknown }[] };
    const sigRes = await fetchJsonWithTimeout<SigResp>(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getSignaturesForAddress",
        params: [input.expectedAddress, { limit: 12, commitment: "confirmed" }],
      }),
    });
    for (const sig of sigRes.data?.result ?? []) {
      const txId = sig.signature;
      if (!txId || sig.err != null || input.usedTxIds.has(txId.toLowerCase())) continue;
      if (sig.blockTime && sig.blockTime * 1000 < createdMs) continue;
      const details = await verifySolana(txId, input.expectedAddress);
      if (details.destinationMatches && details.amountReceived != null && amountsMatchClosely(details.amountReceived, input.expectedAmount)) {
        return {
          txId,
          amountReceived: details.amountReceived,
          confirmed: details.confirmed,
          transactionTimestamp: details.transactionTimestamp,
          source: details.source,
        };
      }
    }
    return null;
  }

  return null;
}
