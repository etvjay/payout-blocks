import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as sdk from '@concordium/web-sdk';

// Testnet only. Nothing in this file may point at mainnet.
export const CHAIN_ID = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
export const GRPC_URL = 'https://grpc.testnet.concordium.com';
export const GRPC_PORT = 20000;
export const CONTRACT_NAME = 'payout_blocks';
/** The policy version the v3 contract starts at. Every decision must carry it. */
export const POLICY_VERSION = 3;
/** The caps the contract is deployed with, in micro CCD: 10 CCD per block and 20 CCD per rolling 24 hours (D2). */
export const PER_BLOCK_MAX_MICRO_CCD = 10_000_000n;
export const DAILY_CAP_MICRO_CCD = 20_000_000n;
/**
 * Who pays the fee for the release loop's calls. `owner` sends them as sponsored transactions, as v2 did on testnet.
 * `none` sends direct calls from the release account, which is cut line 2 in the plan.
 */
export const RELEASE_SPONSOR: 'owner' | 'none' = process.env.RELEASE_SPONSOR === 'none' ? 'none' : 'owner';
/** The longest brief the owner can send, in characters. Its SHA-256 is fixed when the block is created. */
export const BRIEF_MAX_CHARS = 20_000;
/** A new block's review window and decision time when the owner gives none, in seconds. */
export const DEFAULT_WINDOW_SECONDS = 172_800;
export const DEFAULT_DECISION_SECONDS = 259_200;
/** The testnet bounds for a block's window and decision time, in seconds. The contract refuses anything outside them. */
export const TIMING_MIN_SECONDS = 60;
export const TIMING_MAX_SECONDS = 604_800;
/** The verifier seed this server signs badge attestations with. Empty when the server has none. Never commit it. */
export const VERIFIER_SEED_HEX = process.env.VERIFIER_SEED_HEX ?? '';
export const MODULE_FILE =
  process.env.PAYOUT_MODULE_FILE ?? fileURLToPath(new URL('../../contract/concordium-out/module.wasm.v3', import.meta.url));
export const DEPLOY_FILE =
  process.env.PAYOUT_DEPLOY_FILE ?? fileURLToPath(new URL('../../deploy/testnet-v3.json', import.meta.url));
export const DB_FILE = process.env.DB_FILE ?? fileURLToPath(new URL('../data/payout-blocks-v3.sqlite', import.meta.url));
/** Delivery files, one per SHA-256. They are client material and are removed 30 days after their block closes. */
export const UPLOAD_DIR = process.env.UPLOAD_DIR ?? fileURLToPath(new URL('../data/uploads', import.meta.url));
export const KEYSTORE_FILE = process.env.KEYSTORE_FILE ?? fileURLToPath(new URL('../keys/testnet.keystore.json', import.meta.url));
/** The judge's model ID. Empty means no model is configured, so nothing is judged and judgments stay advisory. */
export const JUDGE_MODEL = process.env.JUDGE_MODEL ?? '';
/**
 * The most the judge may spend on model calls in any rolling 24 hours, in USD at list price. Required when JUDGE_MODEL names a
 * model: with no cap set, the judge does not start. Empty means no cap is set.
 */
export const JUDGE_SPEND_CAP_USD = process.env.JUDGE_SPEND_CAP_USD ?? '';
/** The Anthropic key file, git-ignored. ANTHROPIC_API_KEY in the environment takes precedence. Never commit it. */
export const ANTHROPIC_KEY_FILE = process.env.ANTHROPIC_KEY_FILE ?? fileURLToPath(new URL('../keys/anthropic.key', import.meta.url));
/** The Nebius key file, git-ignored. NEBIUS_API_KEY in the environment takes precedence. Never commit it. */
export const NEBIUS_KEY_FILE = process.env.NEBIUS_KEY_FILE ?? fileURLToPath(new URL('../keys/nebius.key', import.meta.url));
/** Names the judge prompt. Each judgment records it. */
export const JUDGE_PROMPT_VERSION = 'judge-v3.0';
/** Attempts per delivery. An answer that is not Accepted or Rejected, or a failed call, uses one. */
export const JUDGE_MAX_ATTEMPTS = 3;
/** How long a judge decision stays valid on chain, in minutes. */
export const JUDGE_DECISION_MINUTES = 30;
/** How long one model call may take before it counts as a timeout. */
export const JUDGE_TIMEOUT_MS = 60_000;

/** A ruling is sent only while its deadline is more than this far away, so it can land before the deadline. */
export const JUDGE_CUTOFF_MS = 60_000;

/**
 * The most blocks one judge pass reads while it looks for a decision it sent. A pass keeps its place, so a long gap is read
 * over several passes, and no ruling is sent until the gap has been read.
 */
export const JUDGE_SCAN_HEIGHTS = 60;

/**
 * How long after a delivery the judge waits for its file. The server stores the file before the chain records the delivery,
 * so a missing file is rare. The judge still waits this long for one, and does not rule on it yet.
 */
export const JUDGE_UPLOAD_GRACE_MS = 120_000;

/** The paid record read, on testnet only. Each payment is a fixed amount in micro CCD, paid to the owner account (credential 0). */
export const X402_PRICE_MICRO_CCD = '100000';
export const X402_ASSET = 'CCD';
/** How long a payment requirement stays valid, in seconds. */
export const X402_MAX_TIMEOUT_SECONDS = 120;
/** How long the facilitator waits for a submitted transfer to finalize, in milliseconds. */
export const X402_FINALIZATION_WAIT_MS = 120_000;
/** How long the record server waits for the facilitator to verify a payment, in milliseconds. */
export const X402_VERIFY_TIMEOUT_MS = 20_000;
/** How long the record server waits for the facilitator to settle a payment. It must exceed the finalization wait. */
export const X402_SETTLE_TIMEOUT_MS = 150_000;
/** The facilitator listens on loopback only. */
export const X402_FACILITATOR_PORT = Number(process.env.X402_FACILITATOR_PORT ?? 3402);
export const X402_FACILITATOR_URL = process.env.X402_FACILITATOR_URL ?? `http://127.0.0.1:${X402_FACILITATOR_PORT}`;
/** The sponsor key file, read only by the facilitator. Git-ignored, mode 0600. Never commit it. */
export const X402_SPONSOR_KEY_FILE =
  process.env.X402_SPONSOR_KEY_FILE ?? fileURLToPath(new URL('../keys/x402-sponsor.key.json', import.meta.url));

/**
 * The accounts the contract uses. The owner is the admin and the payee is the worker. judgeA and judgeB are the two
 * judges: the first ruling and the appeal ruling come from different ones. release sends release and settle.
 */
export const ROLES = ['owner', 'payee', 'judgeA', 'judgeB', 'release'] as const;
export type Role = (typeof ROLES)[number];
export type Keystore = {
  seedHex: string;
  accounts: Partial<Record<Role, { credNumber: number; address: string }>>;
};

export type DeployRecord = {
  network: 'testnet';
  chainId: string;
  moduleRef: string;
  moduleSha256: string;
  contractIndex: number;
  contractSubindex: number;
  contractAddress: string;
  admin: string;
  payee: string;
  judgeA: string;
  judgeB: string;
  release: string;
  policyVersion: number;
  perBlockMaxMicroCcd: number;
  dailyCapMicroCcd: number;
  verifierKeyPublic: string;
  deployTx: string;
  initTx: string;
};

export function loadDeployRecord(file: string = DEPLOY_FILE): DeployRecord {
  return JSON.parse(readFileSync(file, 'utf8')) as DeployRecord;
}

export function loadKeystore(file: string = KEYSTORE_FILE): Keystore {
  const ks = JSON.parse(readFileSync(file, 'utf8')) as Keystore;
  if (!/^[0-9a-f]+$/i.test(ks.seedHex ?? '')) throw new Error(`${file}: seedHex missing`);
  for (const role of ROLES) {
    if (!ks.accounts?.[role]) throw new Error(`${file}: no ${role} account`);
  }
  return ks;
}

/** The account address for a role, and a signer for its first credential key. */
export function accountOf(ks: Keystore, role: Role) {
  const entry = ks.accounts[role];
  if (!entry) throw new Error(`keystore has no ${role} account`);
  const wallet = sdk.ConcordiumHdWallet.fromHex(ks.seedHex, 'Testnet');
  const key = wallet.getAccountSigningKey(0, 0, entry.credNumber).toString('hex');
  return { address: entry.address, signer: sdk.buildBasicAccountSigner(key) };
}

export function grpcClient(): sdk.ConcordiumGRPCWebClient {
  return new sdk.ConcordiumGRPCWebClient(GRPC_URL, GRPC_PORT);
}
