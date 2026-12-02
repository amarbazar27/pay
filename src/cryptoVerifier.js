/**
 * Direct On-Chain USDT Auto-Verifier (0% Fee via Public Blockchain RPCs & TronGrid).
 * Zero paid API keys required.
 */

const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7a163c4a11628f55a4df523b3ef';
const MAX_TX_AGE_MS = 48 * 60 * 60 * 1000;

export const USDT_NETWORKS = {
  bep20: {
    id: 'bep20',
    label: 'BNB Smart Chain (BEP20)',
    kind: 'evm',
    contract: '0x55d398326f99059ff775485246999027b3197955',
    decimals: 18,
    rpcs: [
      'https://bsc-dataseed.binance.org',
      'https://bsc-dataseed1.defibit.io',
      'https://bsc-rpc.publicnode.com',
    ],
  },
  polygon: {
    id: 'polygon',
    label: 'Polygon (POS)',
    kind: 'evm',
    contract: '0xc2132d05d31c914a87c6611c10748aeb04b58e8f',
    decimals: 6,
    rpcs: [
      'https://polygon-bor-rpc.publicnode.com',
      'https://polygon-rpc.com',
      'https://1rpc.io/matic',
    ],
  },
  arbitrum: {
    id: 'arbitrum',
    label: 'Arbitrum One',
    kind: 'evm',
    contract: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9',
    decimals: 6,
    rpcs: [
      'https://arb1.arbitrum.io/rpc',
      'https://arbitrum-one-rpc.publicnode.com',
    ],
  },
  trc20: {
    id: 'trc20',
    label: 'TRON (TRC20)',
    kind: 'tron',
    contract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    decimals: 6,
  },
};

export function normalizeTxHash(raw, networkId) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (networkId === 'trc20') {
    const clean = trimmed.replace(/^0x/i, '').toLowerCase();
    return /^[a-f0-9]{64}$/.test(clean) ? clean : '';
  }
  const clean = trimmed.toLowerCase();
  if (/^0x[a-f0-9]{64}$/.test(clean)) return clean;
  if (/^[a-f0-9]{64}$/.test(clean)) return `0x${clean}`;
  return '';
}

export function bigIntUnitsToFloat(rawHexOrDec, decimals) {
  const val = BigInt(rawHexOrDec || '0');
  const scale = decimals > 4 ? 10n ** BigInt(decimals - 4) : 1n;
  const scaled = Number(val / scale);
  return decimals > 4 ? scaled / 10000 : scaled / Math.pow(10, decimals);
}

function topicToEvmAddress(topic) {
  const hex = String(topic || '').toLowerCase().replace(/^0x/, '');
  if (hex.length < 40) return '';
  return `0x${hex.slice(-40)}`;
}

async function callEvmRpc(rpcs, method, params) {
  let lastErr = null;
  for (const rpcUrl of rpcs) {
    try {
      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) continue;
      const json = await res.json();
      if (json && 'result' in json && !json.error) return json.result;
      lastErr = json?.error?.message || 'RPC error';
    } catch (e) {
      lastErr = e.message;
    }
  }
  throw new Error(lastErr || 'All public RPC nodes failed');
}

async function verifyEvmUsdtTx({ net, txHash, recipientAddress }) {
  const expectedWallet = String(recipientAddress || '').trim().toLowerCase();
  if (!/^0x[a-f0-9]{40}$/.test(expectedWallet)) {
    return { status: 'denied', reason: 'USDT wallet address not configured on server' };
  }

  let receipt;
  try {
    receipt = await callEvmRpc(net.rpcs, 'eth_getTransactionReceipt', [txHash]);
  } catch {
    return { status: 'pending_confirmation', reason: 'RPC busy, retry shortly' };
  }

  if (!receipt) {
    return { status: 'pending_confirmation', reason: 'Transaction pending on chain' };
  }
  if (receipt.status !== '0x1') {
    return { status: 'denied', reason: 'Transaction failed/reverted on chain' };
  }

  let totalMatched = 0;
  let fromAddress = '';
  for (const log of receipt.logs || []) {
    if (String(log.address || '').toLowerCase() !== net.contract.toLowerCase()) continue;
    const topics = log.topics || [];
    if (String(topics[0] || '').toLowerCase() !== ERC20_TRANSFER_TOPIC) continue;
    if (topicToEvmAddress(topics[2]) !== expectedWallet) continue;
    totalMatched += bigIntUnitsToFloat(log.data || '0x0', net.decimals);
    if (!fromAddress) fromAddress = topicToEvmAddress(topics[1]);
  }

  if (totalMatched <= 0) {
    return { status: 'denied', reason: 'No matching USDT deposit found for wallet' };
  }

  if (receipt.blockNumber) {
    try {
      const block = await callEvmRpc(net.rpcs, 'eth_getBlockByNumber', [receipt.blockNumber, false]);
      const tsSec = block?.timestamp ? Number(BigInt(block.timestamp)) : 0;
      if (tsSec > 0 && tsSec * 1000 < Date.now() - MAX_TX_AGE_MS) {
        return { status: 'denied', reason: 'Transaction is older than 48 hours' };
      }
    } catch {
      // Optional timestamp lookup fallback
    }
  }

  return {
    status: 'verified',
    amountUsdt: Number(totalMatched.toFixed(4)),
    fromAddress,
    blockNumber: receipt.blockNumber || '',
  };
}

async function verifyTronTrc20Tx({ txHash, recipientAddress }) {
  const expectedWallet = String(recipientAddress || '').trim();
  if (!/^T[a-zA-Z0-9]{33}$/.test(expectedWallet)) {
    return { status: 'denied', reason: 'TRC20 wallet address not configured on server' };
  }

  try {
    const res = await fetch(`https://api.trongrid.io/v1/transactions/${txHash}/events`, {
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const data = await res.json();
      const events = Array.isArray(data?.data) ? data.data : [];
      if (events.length > 0) {
        let totalUsdt = 0;
        let fromAddr = '';
        let txTs = 0;
        for (const ev of events) {
          if (ev.contract_address !== USDT_NETWORKS.trc20.contract) continue;
          if (ev.event_name !== 'Transfer') continue;
          const r = ev.result || {};
          if (r.to === expectedWallet || ev._to === expectedWallet) {
            totalUsdt += bigIntUnitsToFloat(r.value || '0', 6);
            if (!fromAddr) fromAddr = r.from || '';
            if (!txTs && ev.block_timestamp) txTs = Number(ev.block_timestamp);
          }
        }
        if (totalUsdt > 0) {
          if (txTs > 0 && txTs < Date.now() - MAX_TX_AGE_MS) {
            return { status: 'denied', reason: 'TRC20 transaction older than 48 hours' };
          }
          return { status: 'verified', amountUsdt: Number(totalUsdt.toFixed(4)), fromAddress: fromAddr };
        }
        return { status: 'denied', reason: 'No matching TRC20 USDT transfer to wallet' };
      }
    }
  } catch {
    // Fall back to Tronscan below
  }

  try {
    const res = await fetch(`https://apilist.tronscanapi.com/api/transaction-info?hash=${txHash}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { status: 'pending_confirmation', reason: 'TRON API unavailable' };
    const info = await res.json();
    if (!info || !info.hash || !info.confirmed) {
      return { status: 'pending_confirmation', reason: 'TRC20 transaction awaiting confirmation' };
    }
    if (info.contractRet && info.contractRet !== 'SUCCESS') {
      return { status: 'denied', reason: 'TRC20 transaction failed on chain' };
    }
    let matchedUsdt = 0;
    let fromAddr = '';
    for (const tr of info.trc20TransferInfo || []) {
      if (tr.contract_address !== USDT_NETWORKS.trc20.contract) continue;
      if (tr.to_address !== expectedWallet) continue;
      matchedUsdt += bigIntUnitsToFloat(tr.amount_str || '0', 6);
      if (!fromAddr) fromAddr = tr.from_address || '';
    }
    if (matchedUsdt <= 0) {
      return { status: 'denied', reason: 'No matching TRC20 USDT transfer to wallet' };
    }
    if (info.timestamp && Number(info.timestamp) < Date.now() - MAX_TX_AGE_MS) {
      return { status: 'denied', reason: 'TRC20 transaction older than 48 hours' };
    }
    return { status: 'verified', amountUsdt: Number(matchedUsdt.toFixed(4)), fromAddress: fromAddr };
  } catch {
    return { status: 'pending_confirmation', reason: 'TRON network timeout' };
  }
}

export async function verifyOnChainUsdtTransfer({ networkId, txHash, recipientAddress }) {
  const net = USDT_NETWORKS[networkId];
  if (!net) return { status: 'denied', reason: 'Unsupported USDT network' };
  const cleanHash = normalizeTxHash(txHash, networkId);
  if (!cleanHash) return { status: 'denied', reason: 'Invalid 64-char TxHash' };
  if (net.kind === 'tron') return verifyTronTrc20Tx({ txHash: cleanHash, recipientAddress });
  return verifyEvmUsdtTx({ net, txHash: cleanHash, recipientAddress });
}
