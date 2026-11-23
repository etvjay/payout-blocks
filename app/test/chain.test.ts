import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as sdk from '@concordium/web-sdk';
import {
  CONTRACT_ERRORS,
  ChainRejected,
  DENY_REASONS,
  acceptBlock,
  appeal,
  approveRelease,
  cancelBlock,
  chainTip,
  createBlock,
  decodeEvent,
  decodeState,
  deposit,
  formatCcd,
  initHeight,
  outcomeOf,
  parseCcd,
  readBlock,
  readEvents,
  readState,
  refundExpired,
  registerAdjudicator,
  release,
  revokeAdjudicator,
  setPaused,
  settle,
  submitDecision,
  submitDelivery,
  useChainDeps,
  withdraw,
} from '../src/chain.ts';
import { rawAddress } from './support/address.ts';

const ADMIN = '44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE';
const PAYEE = '3Zjf3XEanV48Bfj4qdEhsVd3tU9aSJmUY423CsRymPiEoEs8mm';
const DUE = new Date('2026-12-01T00:00:00.000Z');
const TX_HASH = 'ab'.repeat(32);
const TEST_KEY = '11'.repeat(32); // throwaway key that signs mocked transactions; never used on chain
const INIT_TX = 'ff'.repeat(32); // stands in for the init transaction in deploy/testnet-v3.json
const INIT_BLOCK = 'ee'.repeat(32);
/** A base58 address whose 32 raw bytes are all `byte`. */
const addressOf = (byte: number): string =>
  sdk.AccountAddress.toBase58(sdk.AccountAddress.fromBuffer(new Uint8Array(32).fill(byte).buffer));
const JUDGE_A = addressOf(5); // the first judge's account in these tests
const RELEASE = addressOf(6); // the release account in these tests
const JUDGE_B = addressOf(7); // the appeal judge's account in these tests
const BRIEF = '11'.repeat(32); // a brief hash
/** The window and decision time that the tests give a block: 48 hours and 72 hours, in whole seconds. */
const TERMS = { windowSeconds: 172_800, decisionSeconds: 259_200 };
const u32 = (value: number): Buffer => {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value);
  return out;
};

const u64 = (value: bigint): Buffer => {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(value);
  return out;
};
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
/** The node's answer to a view call: the state bytes as the return value. */
const viewResult = (bytes: Uint8Array): unknown => ({
  tag: 'success',
  events: [],
  returnValue: sdk.ReturnValue.fromBuffer(new Uint8Array(bytes).buffer),
});
const base58Of = (value: unknown): string =>
  typeof value === 'string' ? value : sdk.AccountAddress.toBase58(value as sdk.AccountAddress.Type);

/** Stands in for the testnet client: records each transaction sent and answers reads from fixed data. */
function fakeChain(options: { state?: Uint8Array; refuseWith?: number } = {}): any[] {
  const sent: any[] = [];
  const client = {
    async getNextAccountNonce() {
      return { nonce: sdk.SequenceNumber.create(3n), allFinal: true };
    },
    async sendTransaction(transaction: unknown) {
      sent.push(transaction);
      return sdk.TransactionHash.fromHexString(TX_HASH);
    },
    async waitForTransactionFinalization() {
      const summary =
        options.refuseWith === undefined
          ? { type: 'accountTransaction', transactionType: 'success' }
          : {
              type: 'accountTransaction',
              transactionType: 'failed',
              rejectReason: {
                tag: 'RejectedReceive',
                contractAddress: { index: 13109n, subindex: 0n },
                receiveName: 'payout_blocks.accept_block',
                rejectReason: options.refuseWith ?? 0,
                parameter: '',
              },
            };
      return { blockHash: 'cd'.repeat(32), summary };
    },
    async invokeContract() {
      return options.state ? viewResult(options.state) : { tag: 'failure', reason: { tag: 'RejectedReceive' } };
    },
  };
  useFakeClient(client);
  return sent;
}

/** Points the chain functions at a fake client and the test accounts. */
function useFakeClient(client: unknown, extra: { pause?: (ms: number) => Promise<void>; readTimeoutMs?: number } = {}): void {
  const account = (address: string) => ({ address, signer: sdk.buildBasicAccountSigner(TEST_KEY) });
  useChainDeps({
    client: client as never,
    contract: CONTRACT,
    initTx: sdk.TransactionHash.fromHexString(INIT_TX),
    accounts: {
      owner: account(ADMIN),
      payee: account(PAYEE),
      judgeA: account(JUDGE_A),
      judgeB: account(JUDGE_B),
      release: account(RELEASE),
    },
    ...extra,
  });
}

type TestBlock = { id: number; status: number; amount: bigint; hash?: Buffer };

/** The contract's state bytes, written by hand from the Rust layout in contract/src/lib.rs. */
function stateBytes(blocks: TestBlock[]): Uint8Array {
  const count = Buffer.alloc(4);
  count.writeUInt32LE(blocks.length);
  const parts: Buffer[] = [
    rawAddress(ADMIN), // admin
    u32(3), // policy_version
    Buffer.from([0]), // paused_until: none
    u64(10_000_000n), // per_block_max
    u64(20_000_000n), // daily_cap
    Buffer.alloc(32, 0x42), // verifier_key
    u32(0), // adjudicators: none
    u64(BigInt(blocks.length)), // next_id
    u64(0n), // reserved
    u32(0), // ledger: none
    u32(0), // replay_ids: none
    count, // blocks: map length
  ];
  for (const block of blocks) {
    parts.push(
      u64(BigInt(block.id)), // map key
      rawAddress(PAYEE), // payee
      u64(block.amount), // amount
      u64(BigInt(DUE.getTime())), // due
      Buffer.from([block.status]), // status tag
      Buffer.alloc(32, 0x11), // brief_hash
      block.hash ? Buffer.concat([Buffer.from([1]), block.hash]) : Buffer.from([0]), // delivery_hash
      Buffer.from([0]), // delivered_at: none
      Buffer.from([0]), // decision_deadline: none
      u64(172_800_000n), // window_ms
      u64(259_200_000n), // decision_ms
      Buffer.from([0]), // ruling: none
      Buffer.from([0]), // appeal: none
    );
  }
  return Buffer.concat(parts);
}

test('createBlock encodes the parameters the contract expects', async () => {
  const sent = fakeChain();
  const hash = await createBlock({ payee: PAYEE, amountCcd: '2.5', due: DUE, briefHash: BRIEF, ...TERMS });
  assert.equal(hash, TX_HASH);
  assert.equal(sent.length, 1);
  const [tx] = sent;
  assert.equal(tx.version, 0, 'owner calls are not sponsored');
  assert.equal(base58Of(tx.header.sender), ADMIN, 'the owner sends create_block');
  assert.equal(String(tx.payload.receiveName), 'payout_blocks.create_block');
  assert.equal(tx.payload.address.index, 13109n);
  assert.equal(tx.payload.address.subindex, 0n);
  const expected = Buffer.concat([
    rawAddress(PAYEE),
    u64(2_500_000n),
    u64(BigInt(DUE.getTime())),
    Buffer.from(BRIEF, 'hex'),
    u64(172_800_000n),
    u64(259_200_000n),
  ]);
  assert.equal(hex(tx.payload.message.buffer), expected.toString('hex'));
});

test('createBlock sends the window and decision time in milliseconds, and refuses times that are not whole seconds', async () => {
  const sent = fakeChain();
  await createBlock({ payee: PAYEE, amountCcd: '1', due: DUE, briefHash: BRIEF, windowSeconds: 60, decisionSeconds: 604_800 });
  assert.equal(sent.length, 1);
  assert.equal(
    hex(sent[0].payload.message.buffer).slice(-32),
    u64(60_000n).toString('hex') + u64(604_800_000n).toString('hex'),
  );
  await assert.rejects(
    () => createBlock({ payee: PAYEE, amountCcd: '1', due: DUE, briefHash: BRIEF, windowSeconds: 1.5, decisionSeconds: 60 }),
    /whole number of seconds/,
  );
  assert.equal(sent.length, 1, 'nothing is sent for a window that is not whole seconds');
});

test('readBlock maps status values to the Status union', async () => {
  const names = ['Created', 'Accepted', 'Delivered', 'Approved', 'Released', 'Refunded', 'Split'];
  const hash = Buffer.alloc(32, 0x5a);
  const blocks: TestBlock[] = names.map((_, status) => ({
    id: status,
    status,
    amount: BigInt(status + 1) * 1_000_000n,
    hash: status >= 2 && status <= 4 ? hash : undefined,
  }));
  fakeChain({ state: stateBytes(blocks) });
  for (const [index, name] of names.entries()) {
    const block = await readBlock(index);
    assert.equal(block.status, name);
    assert.equal(block.id, index);
    assert.equal(block.payee, PAYEE);
    assert.equal(block.amountMicroCcd, BigInt(index + 1) * 1_000_000n);
    assert.equal(block.due.getTime(), DUE.getTime());
    assert.equal(block.deliveryHash, index >= 2 && index <= 4 ? hash.toString('hex') : null);
    assert.equal(block.windowMs, 172_800_000);
    assert.equal(block.decisionMs, 259_200_000);
    assert.equal(block.ruling, null);
    assert.equal(block.appeal, null);
  }
  await assert.rejects(() => readBlock(7), /no block 7/);
});

test('release is sent by the release account and sponsored by the owner', async () => {
  const sent = fakeChain();
  await release(4);
  assert.equal(sent.length, 1);
  const [tx] = sent;
  assert.equal(tx.version, 1, 'sponsored transactions use format version 1');
  assert.equal(base58Of(tx.header.sender), RELEASE, 'the release account sends release');
  assert.equal(base58Of(tx.header.sponsor), ADMIN, 'the owner pays the fee');
  assert.equal(String(tx.payload.receiveName), 'payout_blocks.release');
  assert.equal(hex(tx.payload.message.buffer), u64(4n).toString('hex'));
});

test('settle is sent by the release account and sponsored by the owner', async () => {
  const sent = fakeChain();
  await settle(5);
  assert.equal(sent.length, 1);
  const [tx] = sent;
  assert.equal(tx.version, 1, 'sponsored transactions use format version 1');
  assert.equal(base58Of(tx.header.sender), RELEASE, 'the release account sends settle');
  assert.equal(base58Of(tx.header.sponsor), ADMIN, 'the owner pays the fee');
  assert.equal(String(tx.payload.receiveName), 'payout_blocks.settle');
  assert.equal(hex(tx.payload.message.buffer), u64(5n).toString('hex'));
});

test('refundExpired is sent by the release account as cancel_block, sponsored by the owner', async () => {
  const sent = fakeChain();
  await refundExpired(6);
  assert.equal(sent.length, 1);
  const [tx] = sent;
  assert.equal(tx.version, 1, 'sponsored transactions use format version 1');
  assert.equal(base58Of(tx.header.sender), RELEASE, 'the release account sends the refund');
  assert.equal(base58Of(tx.header.sponsor), ADMIN, 'the owner pays the fee');
  assert.equal(String(tx.payload.receiveName), 'payout_blocks.cancel_block');
  assert.equal(hex(tx.payload.message.buffer), u64(6n).toString('hex'));
});

test('appeal is sent by the side that appeals: the owner after an acceptance, the payee after a rejection', async () => {
  const sent = fakeChain();
  await appeal(3, 'owner');
  await appeal(3, 'payee');
  assert.equal(sent.length, 2);
  assert.equal(base58Of(sent[0].header.sender), ADMIN, 'the owner appeals an acceptance');
  assert.equal(base58Of(sent[1].header.sender), PAYEE, 'the payee appeals a rejection');
  for (const tx of sent) {
    assert.equal(tx.version, 0, 'appeals are not sponsored');
    assert.equal(String(tx.payload.receiveName), 'payout_blocks.appeal');
    assert.equal(hex(tx.payload.message.buffer), u64(3n).toString('hex'));
  }
});

test('submitDelivery refuses a hash that is not 64 hex characters', async () => {
  const sent = fakeChain();
  await assert.rejects(() => submitDelivery(0, 'abc'), /64 hex characters/);
  await assert.rejects(() => submitDelivery(0, 'zz'.repeat(32)), /64 hex characters/);
  assert.equal(sent.length, 0, 'nothing is sent for a bad hash');
});

test('a transaction the contract refuses throws ChainRejected with the error name', async () => {
  fakeChain({ refuseWith: -7 }); // WrongStatus is the contract's seventh error
  await assert.rejects(
    () => acceptBlock(0),
    (error: unknown) => error instanceof ChainRejected && /WrongStatus/.test(error.message),
  );
});

test('parseCcd reads up to six decimals and refuses anything else', () => {
  assert.equal(parseCcd('2.5'), 2_500_000n);
  assert.equal(parseCcd('10'), 10_000_000n);
  assert.equal(parseCcd('0.000001'), 1n);
  assert.equal(formatCcd(2_500_000n), '2.500000');
  for (const text of ['', '-1', '1e3', '1.0000001', '1,5', '.5', 'abc']) {
    assert.throws(() => parseCcd(text), /not a CCD amount/, text);
  }
});

test('decodeEvent reads every event the contract logs', () => {
  const hash = Buffer.alloc(32, 0x7e);
  const due = BigInt(DUE.getTime());
  const later = due + 86_400_000n;
  const cases: Array<[string, Buffer, unknown]> = [
    ['Deposited', Buffer.concat([Buffer.from([0]), u64(100n)]), { name: 'Deposited', amountMicroCcd: 100n }],
    [
      'BlockCreated',
      Buffer.concat([
        Buffer.from([1]),
        u64(7n),
        rawAddress(PAYEE),
        u64(500_000n),
        u64(due),
        u64(172_800_000n),
        u64(259_200_000n),
      ]),
      {
        name: 'BlockCreated',
        id: 7,
        payee: PAYEE,
        amountMicroCcd: 500_000n,
        due: DUE,
        windowMs: 172_800_000,
        decisionMs: 259_200_000,
      },
    ],
    ['BlockAccepted', Buffer.concat([Buffer.from([2]), u64(7n)]), { name: 'BlockAccepted', id: 7 }],
    [
      'DeliverySubmitted',
      Buffer.concat([Buffer.from([3]), u64(7n), hash, u64(later)]),
      {
        name: 'DeliverySubmitted',
        id: 7,
        deliveryHash: hash.toString('hex'),
        decisionDeadline: new Date(Number(later)),
      },
    ],
    ['ReleaseApproved', Buffer.concat([Buffer.from([4]), u64(7n)]), { name: 'ReleaseApproved', id: 7 }],
    [
      'Released by approval',
      Buffer.concat([Buffer.from([5]), u64(7n), rawAddress(PAYEE), u64(500_000n), hash, Buffer.from([0, 0])]),
      {
        name: 'Released',
        id: 7,
        payee: PAYEE,
        amountMicroCcd: 500_000n,
        deliveryHash: hash.toString('hex'),
        path: 'Approval',
        decisionId: null,
      },
    ],
    [
      'Released by judgment',
      Buffer.concat([Buffer.from([5]), u64(7n), rawAddress(PAYEE), u64(500_000n), hash, Buffer.from([1, 1]), Buffer.alloc(32, 3)]),
      {
        name: 'Released',
        id: 7,
        payee: PAYEE,
        amountMicroCcd: 500_000n,
        deliveryHash: hash.toString('hex'),
        path: 'Judgment',
        decisionId: Buffer.alloc(32, 3).toString('hex'),
      },
    ],
    [
      'Released by appeal',
      Buffer.concat([Buffer.from([5]), u64(7n), rawAddress(PAYEE), u64(500_000n), hash, Buffer.from([2, 1]), Buffer.alloc(32, 4)]),
      {
        name: 'Released',
        id: 7,
        payee: PAYEE,
        amountMicroCcd: 500_000n,
        deliveryHash: hash.toString('hex'),
        path: 'Appeal',
        decisionId: Buffer.alloc(32, 4).toString('hex'),
      },
    ],
    [
      'Refunded for a rejection',
      Buffer.concat([Buffer.from([6]), u64(8n), u64(2_000_000n), Buffer.from([2])]),
      { name: 'Refunded', id: 8, amountMicroCcd: 2_000_000n, reason: 'Rejected' },
    ],
    [
      'Split with no ruling',
      Buffer.concat([Buffer.from([7]), u64(9n), u64(1_500_000n), u64(1_500_000n), Buffer.from([0])]),
      { name: 'Split', id: 9, workerMicroCcd: 1_500_000n, ownerMicroCcd: 1_500_000n, reason: 'NoRuling' },
    ],
    [
      'PausedChanged on',
      Buffer.concat([Buffer.from([8, 1, 1]), u64(later)]),
      { name: 'PausedChanged', paused: true, until: new Date(Number(later)) },
    ],
    ['PausedChanged off', Buffer.from([8, 0, 0]), { name: 'PausedChanged', paused: false, until: null }],
    ['Withdrawn', Buffer.concat([Buffer.from([9]), u64(250_000n)]), { name: 'Withdrawn', amountMicroCcd: 250_000n }],
    [
      'Denied for a block',
      Buffer.concat([Buffer.from([10, 1]), u64(7n), Buffer.from([1])]),
      { name: 'Denied', block: 7, reason: 'DailyCap' },
    ],
    ['Denied for a create', Buffer.from([10, 0, 2]), { name: 'Denied', block: null, reason: 'Paused' }],
    [
      'DecisionRecorded by the first judge',
      Buffer.concat([Buffer.from([11]), u64(7n), Buffer.from([0]), Buffer.alloc(32, 3), Buffer.from([0]), hash]),
      {
        name: 'DecisionRecorded',
        block: 7,
        role: 'First',
        decisionId: Buffer.alloc(32, 3).toString('hex'),
        outcome: 'Accepted',
        evidenceHash: hash.toString('hex'),
      },
    ],
    [
      'DecisionRecorded by the appeal judge',
      Buffer.concat([Buffer.from([11]), u64(7n), Buffer.from([1]), Buffer.alloc(32, 4), Buffer.from([2]), hash]),
      {
        name: 'DecisionRecorded',
        block: 7,
        role: 'Appeal',
        decisionId: Buffer.alloc(32, 4).toString('hex'),
        outcome: 'Undetermined',
        evidenceHash: hash.toString('hex'),
      },
    ],
    [
      'WindowOpened',
      Buffer.concat([Buffer.from([12]), u64(7n), u64(due)]),
      { name: 'WindowOpened', block: 7, windowEnd: DUE },
    ],
    [
      'AppealOpened',
      Buffer.concat([Buffer.from([13]), u64(7n), Buffer.from([1]), u64(later)]),
      { name: 'AppealOpened', block: 7, byPayee: true, deadline: new Date(Number(later)) },
    ],
    [
      'AdjudicatorRegistered',
      Buffer.concat([Buffer.from([14]), rawAddress(JUDGE_A)]),
      { name: 'AdjudicatorRegistered', adjudicator: JUDGE_A },
    ],
    [
      'AdjudicatorRevoked',
      Buffer.concat([Buffer.from([15]), rawAddress(JUDGE_A)]),
      { name: 'AdjudicatorRevoked', adjudicator: JUDGE_A },
    ],
  ];
  for (const [label, bytes, expected] of cases) {
    assert.deepEqual(decodeEvent(bytes), expected, label);
  }
  assert.throws(() => decodeEvent(Buffer.from([16])), /unknown contract event tag 16/);
});

test('decodeState refuses bytes left over after the last block', () => {
  const bytes = stateBytes([]);
  assert.deepEqual(decodeState(bytes).blocks, []);
  assert.throws(() => decodeState(Buffer.concat([Buffer.from(bytes), Buffer.from([0])])), /trailing/);
});

test('each call is sent by the role the contract allows, with its entrypoint and parameter', async () => {
  const sent = fakeChain();
  await acceptBlock(7);
  await submitDelivery(7, 'ab'.repeat(32));
  await approveRelease(7);
  await cancelBlock(7);
  const expected = [
    { sender: PAYEE, receiveName: 'payout_blocks.accept_block', parameter: '070000000000000000' }, // the id (8 bytes), then a 0 byte for no attestation
    { sender: PAYEE, receiveName: 'payout_blocks.submit_delivery', parameter: `0700000000000000${'ab'.repeat(32)}` },
    { sender: ADMIN, receiveName: 'payout_blocks.approve_release', parameter: '0700000000000000' },
    { sender: ADMIN, receiveName: 'payout_blocks.cancel_block', parameter: '0700000000000000' },
  ];
  assert.equal(sent.length, expected.length);
  sent.forEach((tx, i) => {
    assert.equal(tx.version, 0, `call ${i} is not sponsored`);
    assert.equal(base58Of(tx.header.sender), expected[i].sender, `call ${i} sender`);
    assert.equal(String(tx.payload.receiveName), expected[i].receiveName, `call ${i} entrypoint`);
    assert.equal(hex(tx.payload.message.buffer), expected[i].parameter, `call ${i} parameter`);
  });
});

test('setPaused sends one byte from the owner: 1 to pause, 0 to resume', async () => {
  const sent = fakeChain();
  await setPaused(true);
  await setPaused(false);
  assert.equal(sent.length, 2);
  sent.forEach((tx, i) => {
    assert.equal(tx.version, 0, `call ${i} is not sponsored`);
    assert.equal(base58Of(tx.header.sender), ADMIN, `call ${i} sender`);
    assert.equal(String(tx.payload.receiveName), 'payout_blocks.set_paused', `call ${i} entrypoint`);
  });
  assert.equal(hex(sent[0].payload.message.buffer), '01', 'pause');
  assert.equal(hex(sent[1].payload.message.buffer), '00', 'resume');
});

test('deposit sends CCD from the owner with an empty parameter', async () => {
  const sent = fakeChain();
  await deposit('1.5');
  assert.equal(sent.length, 1);
  const [tx] = sent;
  assert.equal(base58Of(tx.header.sender), ADMIN);
  assert.equal(String(tx.payload.receiveName), 'payout_blocks.deposit');
  assert.equal(tx.payload.amount.microCcdAmount, 1_500_000n);
  assert.equal(hex(tx.payload.message.buffer), '');
});

test('calls from one account are sent one after another', async () => {
  const trace: string[] = [];
  const hashes = ['11'.repeat(32), '22'.repeat(32)];
  let sends = 0;
  useFakeClient({
    async getNextAccountNonce() {
      return { nonce: sdk.SequenceNumber.create(3n), allFinal: true };
    },
    async sendTransaction() {
      const hash = hashes[sends++];
      trace.push(`send ${hash.slice(0, 2)}`);
      return sdk.TransactionHash.fromHexString(hash);
    },
    async waitForTransactionFinalization(hash: sdk.TransactionHash.Type) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      trace.push(`final ${sdk.TransactionHash.toHexString(hash).slice(0, 2)}`);
      return { blockHash: 'cd'.repeat(32), summary: { type: 'accountTransaction', transactionType: 'success' } };
    },
  });
  await Promise.all([
    createBlock({ payee: PAYEE, amountCcd: '1', due: DUE, briefHash: BRIEF, ...TERMS }),
    createBlock({ payee: PAYEE, amountCcd: '2', due: DUE, briefHash: BRIEF, ...TERMS }),
  ]);
  assert.deepEqual(trace, ['send 11', 'final 11', 'send 22', 'final 22']);
});

const CONTRACT = sdk.ContractAddress.create(13109n, 0n);
const OTHER_CONTRACT = sdk.ContractAddress.create(13107n, 0n);

const depositedBytes = (amount: bigint): Buffer => Buffer.concat([Buffer.from([0]), u64(amount)]);
const createdBytes = (id: bigint, payee: string, amount: bigint, due: Date): Buffer =>
  Buffer.concat([
    Buffer.from([1]),
    u64(id),
    rawAddress(payee),
    u64(amount),
    u64(BigInt(due.getTime())),
    u64(172_800_000n), // window: 48 hours
    u64(259_200_000n), // decision time: 72 hours
  ]);
const acceptedBytes = (id: bigint): Buffer => Buffer.concat([Buffer.from([2]), u64(id)]);

/** An account transaction that updated a contract and logged these events, as the SDK returns it. */
function updateSummary(txHash: string, contract: sdk.ContractAddress.Type, logged: Buffer[]): sdk.BlockItemSummary {
  return {
    index: 0n,
    energyCost: sdk.Energy.create(1_000),
    hash: sdk.TransactionHash.fromHexString(txHash),
    type: sdk.TransactionSummaryType.AccountTransaction,
    cost: 0n,
    sender: sdk.AccountAddress.fromBase58(ADMIN),
    transactionType: sdk.TransactionKindString.Update,
    events: [
      {
        tag: sdk.TransactionEventTag.Updated,
        address: contract,
        instigator: { type: 'AddressAccount', address: sdk.AccountAddress.fromBase58(ADMIN) },
        amount: sdk.CcdAmount.zero(),
        contractVersion: 1,
        message: sdk.Parameter.empty(),
        receiveName: sdk.ReceiveName.fromString('payout_blocks.deposit'),
        events: logged.map((bytes) => sdk.ContractEvent.fromBuffer(new Uint8Array(bytes).buffer)),
      },
    ],
  };
}

/** Three finalized blocks: an unrelated contract's event at 5, an empty block at 6, and two events at 7. */
const SCAN = [
  {
    height: 5n,
    hash: '51'.repeat(32),
    slot: new Date('2026-11-21T15:00:00.000Z'),
    items: [
      updateSummary('a1'.repeat(32), CONTRACT, [depositedBytes(100n)]),
      updateSummary('a2'.repeat(32), OTHER_CONTRACT, [depositedBytes(999n)]),
    ],
  },
  { height: 6n, hash: '61'.repeat(32), slot: new Date('2026-11-21T15:00:02.000Z'), items: [] },
  {
    height: 7n,
    hash: '71'.repeat(32),
    slot: new Date('2026-11-21T15:00:05.000Z'),
    items: [updateSummary('c3'.repeat(32), CONTRACT, [createdBytes(0n, PAYEE, 500_000n, DUE), acceptedBytes(0n)])],
  },
];

/** A fake client that serves the SCAN blocks, with the given last finalized height. */
function useScanChain(tip: bigint): void {
  const blockAt = (hash: sdk.BlockHash.Type) => SCAN.find((block) => block.hash === sdk.BlockHash.toHexString(hash));
  useFakeClient({
    async getConsensusStatus() {
      return { lastFinalizedBlockHeight: tip };
    },
    async *getFinalizedBlocksFrom(start: bigint, end: bigint) {
      for (const block of SCAN) {
        if (block.height >= start && block.height <= end) {
          yield { hash: sdk.BlockHash.fromHexString(block.hash), height: block.height };
        }
      }
    },
    async getBlocksAtHeight(height: bigint) {
      const block = SCAN.find((candidate) => candidate.height === height);
      return block ? [sdk.BlockHash.fromHexString(block.hash)] : [];
    },
    async *getBlockTransactionEvents(hash: sdk.BlockHash.Type) {
      const items = blockAt(hash)?.items ?? [];
      yield* items;
    },
    async getBlockInfo(hash: sdk.BlockHash.Type) {
      return { blockSlotTime: blockAt(hash)?.slot };
    },
  });
}

test("readEvents returns this contract's events with block height, block time and transaction hash", async () => {
  useScanChain(7n);
  const events = await readEvents(5n);
  assert.deepEqual(events, [
    {
      name: 'Deposited',
      amountMicroCcd: 100n,
      blockHeight: 5n,
      blockTime: new Date('2026-11-21T15:00:00.000Z'),
      transactionHash: 'a1'.repeat(32),
    },
    {
      name: 'BlockCreated',
      id: 0,
      payee: PAYEE,
      amountMicroCcd: 500_000n,
      due: DUE,
      windowMs: 172_800_000,
      decisionMs: 259_200_000,
      blockHeight: 7n,
      blockTime: new Date('2026-11-21T15:00:05.000Z'),
      transactionHash: 'c3'.repeat(32),
    },
    {
      name: 'BlockAccepted',
      id: 0,
      blockHeight: 7n,
      blockTime: new Date('2026-11-21T15:00:05.000Z'),
      transactionHash: 'c3'.repeat(32),
    },
  ]);
});

test('readEvents returns nothing above the last finalized block', async () => {
  useScanChain(7n);
  assert.deepEqual(await readEvents(8n), []);
});

test('chainTip returns the height of the last finalized block', async () => {
  useFakeClient({
    async getConsensusStatus() {
      return { lastFinalizedBlockHeight: 42n };
    },
  });
  assert.equal(await chainTip(), 42n);
});

test('initHeight returns the height of the block that holds the init transaction', async () => {
  const asked: string[] = [];
  useFakeClient({
    async waitForTransactionFinalization(hash: sdk.TransactionHash.Type) {
      asked.push(sdk.TransactionHash.toHexString(hash));
      return {
        blockHash: sdk.BlockHash.fromHexString(INIT_BLOCK),
        summary: { type: 'accountTransaction', transactionType: 'initContract' },
      };
    },
    async getBlockInfo(hash: sdk.BlockHash.Type) {
      assert.equal(sdk.BlockHash.toHexString(hash), INIT_BLOCK, 'the init transaction is read from its own block');
      return { blockHeight: 51108444n };
    },
  });
  assert.equal(await initHeight(), 51108444n);
  assert.deepEqual(asked, [INIT_TX]);
});

test('readEvents stops at the block it is given', async () => {
  useScanChain(7n);
  const events = await readEvents(5n, 6n);
  assert.deepEqual(
    events.map((event) => event.name),
    ['Deposited'],
    'block 7 is outside the range, so its events are not read',
  );
});

test('readEvents retries a block lookup the gateway refuses', async () => {
  let lists = 0;
  useFakeClient(
    {
      async getConsensusStatus() {
        return { lastFinalizedBlockHeight: 7n };
      },
      async *getFinalizedBlocksFrom() {
        yield { hash: sdk.BlockHash.fromHexString(SCAN[2].hash), height: 7n };
      },
      async getBlocksAtHeight() {
        lists += 1;
        if (lists === 1) throw new Error('Too Many Requests');
        return [sdk.BlockHash.fromHexString(SCAN[2].hash)];
      },
      async *getBlockTransactionEvents() {
        yield* SCAN[2].items;
      },
      async getBlockInfo() {
        return { blockSlotTime: SCAN[2].slot };
      },
    },
    { pause: async () => {} },
  );
  const events = await readEvents(7n);
  assert.deepEqual(
    events.map((event) => event.name),
    ['BlockCreated', 'BlockAccepted'],
  );
  assert.equal(lists, 2, 'the block was looked up twice');
});

test('readEvents retries a block read that fails part way, and returns each event once', async () => {
  const created = updateSummary('c3'.repeat(32), CONTRACT, [createdBytes(0n, PAYEE, 500_000n, DUE)]);
  const accepted = updateSummary('c4'.repeat(32), CONTRACT, [acceptedBytes(0n)]);
  let reads = 0;
  useFakeClient(
    {
      async getConsensusStatus() {
        return { lastFinalizedBlockHeight: 7n };
      },
      async *getFinalizedBlocksFrom() {
        yield { hash: sdk.BlockHash.fromHexString(SCAN[2].hash), height: 7n };
      },
      async getBlocksAtHeight() {
        return [sdk.BlockHash.fromHexString(SCAN[2].hash)];
      },
      async *getBlockTransactionEvents() {
        reads += 1;
        yield created;
        if (reads === 1) throw new Error('Too Many Requests');
        yield accepted;
      },
      async getBlockInfo() {
        return { blockSlotTime: SCAN[2].slot };
      },
    },
    { pause: async () => {} },
  );
  const events = await readEvents(7n);
  assert.deepEqual(
    events.map((event) => event.name),
    ['BlockCreated', 'BlockAccepted'],
  );
  assert.equal(reads, 2, 'the block was read again from the start');
});

test('readEvents waits longer before each retry, and gives up after six attempts', async () => {
  const pauses: number[] = [];
  let attempts = 0;
  useFakeClient(
    {
      async getConsensusStatus() {
        return { lastFinalizedBlockHeight: 7n };
      },
      async *getFinalizedBlocksFrom() {
        yield { hash: sdk.BlockHash.fromHexString(SCAN[2].hash), height: 7n };
      },
      async getBlocksAtHeight() {
        return [sdk.BlockHash.fromHexString(SCAN[2].hash)];
      },
      async *getBlockTransactionEvents() {
        attempts += 1;
        throw new Error('Too Many Requests');
      },
    },
    {
      pause: async (ms: number) => {
        pauses.push(ms);
      },
    },
  );
  await assert.rejects(() => readEvents(7n), /Too Many Requests/);
  assert.equal(attempts, 6, 'six attempts in all');
  assert.deepEqual(pauses, [500, 1000, 2000, 4000, 8000], 'a pause that doubles before each retry');
});

/** The hash the SDK gives a finalized transaction: the name the node knows it by. */
const hashOf = (transaction: sdk.Transaction.Finalized): string =>
  Buffer.from(sdk.Transaction.getAccountTransactionHash(transaction)).toString('hex');
const NONCE_3 = () => ({ nonce: sdk.SequenceNumber.create(3n), allFinal: true });
const FINALIZED = { blockHash: 'cd'.repeat(32), summary: { type: 'accountTransaction', transactionType: 'success' } };

test('a nonce read the gateway refuses is retried, and the transaction is sent once', async () => {
  let nonceReads = 0;
  const sent: string[] = [];
  const pauses: number[] = [];
  useFakeClient(
    {
      async getNextAccountNonce() {
        nonceReads += 1;
        if (nonceReads === 1) throw new Error('Bad Gateway');
        return NONCE_3();
      },
      async sendTransaction(transaction: sdk.Transaction.Finalized) {
        sent.push(hashOf(transaction));
        return sdk.TransactionHash.fromHexString(hashOf(transaction));
      },
      async waitForTransactionFinalization() {
        return FINALIZED;
      },
    },
    { pause: async (ms: number) => void pauses.push(ms) },
  );
  await createBlock({ payee: PAYEE, amountCcd: '1', due: DUE, briefHash: BRIEF, ...TERMS });
  assert.equal(nonceReads, 2, 'the nonce was asked for again');
  assert.equal(sent.length, 1, 'one transaction was sent');
  assert.deepEqual(pauses, [500], 'the retry waited before asking again');
});

test('a send the gateway fails after the node took it is not sent again', async () => {
  const held = new Set<string>();
  const sent: string[] = [];
  useFakeClient(
    {
      async getNextAccountNonce() {
        return NONCE_3();
      },
      async sendTransaction(transaction: sdk.Transaction.Finalized) {
        const hash = hashOf(transaction);
        sent.push(hash);
        held.add(hash); // the node takes the transaction, then the reply is lost
        if (sent.length === 1) throw new Error('Bad Gateway');
        return sdk.TransactionHash.fromHexString(hash);
      },
      async getBlockItemStatus(hash: sdk.TransactionHash.Type) {
        if (!held.has(sdk.TransactionHash.toHexString(hash))) throw new Error('not found');
        return { status: 'received' };
      },
      async waitForTransactionFinalization() {
        return FINALIZED;
      },
    },
    { pause: async () => {} },
  );
  const hash = await createBlock({ payee: PAYEE, amountCcd: '1', due: DUE, briefHash: BRIEF, ...TERMS });
  assert.equal(sent.length, 1, 'the node already held the transaction, so it was not sent again');
  assert.equal(hash, sent[0]);
});

test('a send that does not answer in time is checked with the node, and not sent again when the node holds it', { timeout: 5000 }, async () => {
  const held = new Set<string>();
  const sent: string[] = [];
  useFakeClient(
    {
      async getNextAccountNonce() {
        return NONCE_3();
      },
      async sendTransaction(transaction: sdk.Transaction.Finalized) {
        const hash = hashOf(transaction);
        sent.push(hash);
        held.add(hash); // the node takes the transaction, but its reply never arrives
        return new Promise<never>(() => {});
      },
      async getBlockItemStatus(hash: sdk.TransactionHash.Type) {
        if (!held.has(sdk.TransactionHash.toHexString(hash))) throw new Error('not found');
        return { status: 'received' };
      },
      async waitForTransactionFinalization() {
        return FINALIZED;
      },
    },
    { pause: async () => {}, readTimeoutMs: 20 },
  );
  const hash = await createBlock({ payee: PAYEE, amountCcd: '1', due: DUE, briefHash: BRIEF, ...TERMS });
  assert.equal(sent.length, 1, 'the node already held the transaction, so it was not sent again');
  assert.equal(hash, sent[0]);
});

test('a send the gateway refuses before the node takes it is retried with the same transaction', async () => {
  const held = new Set<string>();
  const sent: string[] = [];
  useFakeClient(
    {
      async getNextAccountNonce() {
        return NONCE_3();
      },
      async sendTransaction(transaction: sdk.Transaction.Finalized) {
        const hash = hashOf(transaction);
        sent.push(hash);
        if (sent.length === 1) throw new Error('Bad Gateway');
        held.add(hash);
        return sdk.TransactionHash.fromHexString(hash);
      },
      async getBlockItemStatus(hash: sdk.TransactionHash.Type) {
        if (!held.has(sdk.TransactionHash.toHexString(hash))) throw new Error('not found');
        return { status: 'received' };
      },
      async waitForTransactionFinalization() {
        return FINALIZED;
      },
    },
    { pause: async () => {} },
  );
  await createBlock({ payee: PAYEE, amountCcd: '1', due: DUE, briefHash: BRIEF, ...TERMS });
  assert.equal(sent.length, 2, 'the send was tried again');
  assert.equal(sent[1], sent[0], 'the retry sends the same transaction, not a new one');
});

test('a send the gateway keeps refusing is given up after six attempts', async () => {
  const pauses: number[] = [];
  let sends = 0;
  useFakeClient(
    {
      async getNextAccountNonce() {
        return NONCE_3();
      },
      async sendTransaction() {
        sends += 1;
        throw new Error('Bad Gateway');
      },
      async getBlockItemStatus() {
        throw new Error('not found');
      },
    },
    { pause: async (ms: number) => void pauses.push(ms) },
  );
  await assert.rejects(() => acceptBlock(0), /Bad Gateway/);
  assert.equal(sends, 6, 'six attempts in all');
  assert.deepEqual(pauses, [500, 1000, 2000, 4000, 8000], 'a pause that doubles before each retry');
});

test('a state read the gateway refuses is retried', async () => {
  let reads = 0;
  const bytes = stateBytes([{ id: 0, status: 0, amount: 1_000_000n }]);
  useFakeClient(
    {
      async invokeContract() {
        reads += 1;
        if (reads === 1) throw new Error('Bad Gateway');
        return viewResult(bytes);
      },
    },
    { pause: async () => {} },
  );
  assert.equal((await readBlock(0)).status, 'Created');
  assert.equal(reads, 2, 'the state was read again');
});

test('readState reads the contract view, so stale bytes in the state entry do not matter', async () => {
  // concordium-std 11.0.0 never shrinks a state entry. A pause that ends shrinks the state, so the entry keeps 8 stale bytes.
  const bytes = stateBytes([{ id: 0, status: 0, amount: 1_000_000n }]);
  const entry = Buffer.concat([Buffer.from(bytes), Buffer.from([0xc3, 0x15, 0x07, 0xa2, 0x01, 0, 0, 0])]);
  const reads: string[] = [];
  useFakeClient(
    {
      async *getInstanceState() {
        reads.push('state entry');
        yield { key: '', value: hex(entry) };
      },
      async invokeContract(context: { method: sdk.ReceiveName.Type }) {
        reads.push(sdk.ReceiveName.toString(context.method));
        return viewResult(bytes);
      },
    },
    { pause: async () => {} },
  );
  const state = await readState();
  assert.deepEqual(reads, ['payout_blocks.view'], 'the state comes from the contract view, not the state entry');
  assert.equal(state.blocks[0].status, 'Created');
});

test('readState fails when the contract view does not return the state', async () => {
  useFakeClient(
    {
      async invokeContract() {
        return { tag: 'failure', reason: { tag: 'RejectedReceive' } };
      },
    },
    { pause: async () => {} },
  );
  await assert.rejects(readState(), /did not return the state/);
});

test('readEvents gives up a block lookup that does not answer, and asks again', { timeout: 5000 }, async () => {
  let lookups = 0;
  useFakeClient(
    {
      async getConsensusStatus() {
        return { lastFinalizedBlockHeight: 7n };
      },
      async *getFinalizedBlocksFrom() {
        yield { hash: sdk.BlockHash.fromHexString(SCAN[2].hash), height: 7n };
      },
      async getBlocksAtHeight() {
        lookups += 1;
        if (lookups === 1) return new Promise<never>(() => {}); // the first lookup never answers
        return [sdk.BlockHash.fromHexString(SCAN[2].hash)];
      },
      async *getBlockTransactionEvents() {
        yield* SCAN[2].items;
      },
      async getBlockInfo() {
        return { blockSlotTime: SCAN[2].slot };
      },
    },
    { pause: async () => {}, readTimeoutMs: 20 },
  );
  const events = await readEvents(7n);
  assert.deepEqual(
    events.map((event) => event.name),
    ['BlockCreated', 'BlockAccepted'],
  );
  assert.equal(lookups, 2, 'the lookup was asked again after it did not answer');
});

test('readEvents gives up a block read that does not answer, closes its stream, and asks again', { timeout: 5000 }, async () => {
  let reads = 0;
  let closed = 0;
  useFakeClient(
    {
      async getConsensusStatus() {
        return { lastFinalizedBlockHeight: 7n };
      },
      async *getFinalizedBlocksFrom() {
        yield { hash: sdk.BlockHash.fromHexString(SCAN[2].hash), height: 7n };
      },
      async getBlocksAtHeight() {
        return [sdk.BlockHash.fromHexString(SCAN[2].hash)];
      },
      async *getBlockTransactionEvents(_hash: sdk.BlockHash.Type, signal?: AbortSignal) {
        reads += 1;
        if (reads === 1) {
          // The first read never answers. Only its abort signal ends it.
          await new Promise<void>((_, reject) => {
            signal?.addEventListener('abort', () => {
              closed += 1;
              reject(new Error('stream closed'));
            });
          });
        }
        yield* SCAN[2].items;
      },
      async getBlockInfo() {
        return { blockSlotTime: SCAN[2].slot };
      },
    },
    { pause: async () => {}, readTimeoutMs: 20 },
  );
  const events = await readEvents(7n);
  assert.deepEqual(
    events.map((event) => event.name),
    ['BlockCreated', 'BlockAccepted'],
  );
  assert.equal(reads, 2, 'the block was read again');
  assert.equal(closed, 1, 'the stalled read was closed through its abort signal');
});

test('readEvents reads at most eight blocks at once, and returns the events in block order', { timeout: 10000 }, async () => {
  const hexOf = (n: number): string => n.toString(16).padStart(2, '0').repeat(32);
  const blocks = Array.from({ length: 20 }, (_, i) => ({
    height: BigInt(i),
    hash: hexOf(i + 1),
    slot: new Date(Date.UTC(2026, 10, 21, 15, 0, i)),
    items: [updateSummary(hexOf(i + 101), CONTRACT, [createdBytes(BigInt(i), PAYEE, 1_000_000n, DUE)])],
  }));
  const blockOf = (hash: sdk.BlockHash.Type) => blocks.find((block) => block.hash === sdk.BlockHash.toHexString(hash))!;
  let inFlight = 0;
  let peak = 0;
  useFakeClient({
    async getConsensusStatus() {
      return { lastFinalizedBlockHeight: 19n };
    },
    async *getFinalizedBlocksFrom(start: bigint, end: bigint) {
      for (const block of blocks) {
        if (block.height >= start && block.height <= end) {
          yield { hash: sdk.BlockHash.fromHexString(block.hash), height: block.height };
        }
      }
    },
    async getBlocksAtHeight(height: bigint) {
      return [sdk.BlockHash.fromHexString(blocks[Number(height)].hash)];
    },
    async *getBlockTransactionEvents(hash: sdk.BlockHash.Type) {
      const block = blockOf(hash);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      // Earlier blocks answer later, so the reads finish out of order.
      await new Promise((resolve) => setTimeout(resolve, (19 - Number(block.height)) * 2));
      inFlight -= 1;
      yield* block.items;
    },
    async getBlockInfo(hash: sdk.BlockHash.Type) {
      return { blockSlotTime: blockOf(hash).slot };
    },
  });
  const events = await readEvents(0n);
  assert.deepEqual(
    events.map((event) => ('id' in event ? event.id : -1)),
    blocks.map((block) => Number(block.height)),
  );
  assert.equal(peak, 8, 'eight block reads ran at once, and no more');
});

test('chainTip gives up a read that does not answer, and asks again', { timeout: 5000 }, async () => {
  let asks = 0;
  useFakeClient(
    {
      async getConsensusStatus() {
        asks += 1;
        if (asks === 1) return new Promise<never>(() => {}); // the first read never answers
        return { lastFinalizedBlockHeight: 42n };
      },
    },
    { pause: async () => {}, readTimeoutMs: 20 },
  );
  assert.equal(await chainTip(), 42n);
  assert.equal(asks, 2, 'the tip was asked for again');
});

test('initHeight gives up a read that does not answer, and asks again', { timeout: 5000 }, async () => {
  let waits = 0;
  useFakeClient(
    {
      async waitForTransactionFinalization() {
        waits += 1;
        if (waits === 1) return new Promise<never>(() => {}); // the first wait never answers
        return {
          blockHash: sdk.BlockHash.fromHexString(INIT_BLOCK),
          summary: { type: 'accountTransaction', transactionType: 'initContract' },
        };
      },
      async getBlockInfo() {
        return { blockHeight: 51108444n };
      },
    },
    { pause: async () => {}, readTimeoutMs: 20 },
  );
  assert.equal(await initHeight(), 51108444n);
  assert.equal(waits, 2, 'the init transaction was waited for again');
});

/** A denial event: the block it refused (or none) and the DenyReason index. */
const deniedBytes = (block: bigint | null, reason: number): Buffer =>
  block === null
    ? Buffer.from([10, 0, reason])
    : Buffer.concat([Buffer.from([10, 1]), u64(block), Buffer.from([reason])]);

/** A fake client whose transactions finalize with this summary. */
function useSummary(summary: unknown): void {
  useFakeClient({
    async waitForTransactionFinalization() {
      return { blockHash: 'cd'.repeat(32), summary };
    },
  });
}

test('createBlock refuses a brief hash that is not 64 hex characters', async () => {
  const sent = fakeChain();
  await assert.rejects(
    () => createBlock({ payee: PAYEE, amountCcd: '1', due: DUE, briefHash: 'abc', ...TERMS }),
    /64 hex characters/,
  );
  assert.equal(sent.length, 0, 'nothing is sent for a bad hash');
});

test('the contract error names follow the v3 Error order', () => {
  assert.equal(CONTRACT_ERRORS.length, 15);
  assert.equal(CONTRACT_ERRORS[3], 'NotAdjudicator');
  assert.equal(CONTRACT_ERRORS[4], 'NotParty');
  assert.equal(CONTRACT_ERRORS[7], 'InsufficientFreeBalance');
  assert.equal(CONTRACT_ERRORS[12], 'RoleConflict');
  assert.equal(CONTRACT_ERRORS[13], 'BadTerms');
  assert.equal(CONTRACT_ERRORS[14], 'EmptyDelivery');
  assert.ok(!(CONTRACT_ERRORS as readonly string[]).includes('NotAgentOrAdmin'), 'the v2 agent role is gone in v3');
});

test('the denial reasons follow the v3 DenyReason order', () => {
  assert.equal(DENY_REASONS.length, 20);
  assert.deepEqual([DENY_REASONS[0], DENY_REASONS[1], DENY_REASONS[2], DENY_REASONS[19]], [
    'PerBlockMax',
    'DailyCap',
    'Paused',
    'DuePassed',
  ]);
});

test('the owner sends each admin call with its parameter', async () => {
  const sent = fakeChain();
  await withdraw('1');
  await registerAdjudicator(JUDGE_A);
  await revokeAdjudicator(JUDGE_A);
  await cancelBlock(3);
  await approveRelease(3);
  const expected: Array<[string, string]> = [
    ['payout_blocks.withdraw', '40420f0000000000'],
    ['payout_blocks.register_adjudicator', '05'.repeat(32)],
    ['payout_blocks.revoke_adjudicator', '05'.repeat(32)],
    ['payout_blocks.cancel_block', '0300000000000000'],
    ['payout_blocks.approve_release', '0300000000000000'],
  ];
  assert.equal(sent.length, expected.length);
  sent.forEach((tx, i) => {
    assert.equal(base58Of(tx.header.sender), ADMIN, `call ${i} sender`);
    assert.equal(String(tx.payload.receiveName), expected[i][0], `call ${i} entrypoint`);
    assert.equal(hex(tx.payload.message.buffer), expected[i][1], `call ${i} parameter`);
  });
});

test('a judge sends submit_decision with the parameter the fixture records, from the judge it names', async () => {
  const sent = fakeChain();
  await submitDecision(
    {
      block: 1,
      decisionId: '03'.repeat(32),
      deliveryHash: '22'.repeat(32),
      briefHash: '11'.repeat(32),
      policyVersion: 3,
      satisfied: true,
      verdict: 'Delivered',
      confidence: 'High',
      evidenceHash: '77'.repeat(32),
      expiry: new Date(1_800_001_800_000),
    },
    'judgeB',
  );
  assert.equal(sent.length, 1);
  const [tx] = sent;
  assert.equal(base58Of(tx.header.sender), JUDGE_B, 'the named judge sends it');
  assert.equal(String(tx.payload.receiveName), 'payout_blocks.submit_decision');
  assert.equal(
    hex(tx.payload.message.buffer),
    `0100000000000000${'03'.repeat(32)}${'22'.repeat(32)}${'11'.repeat(32)}03000000010000${'77'.repeat(32)}40c77718a3010000`,
  );
});

test('outcomeOf reads a Denied event as a refusal, with its reason and block', async () => {
  useSummary(updateSummary(TX_HASH, CONTRACT, [deniedBytes(3n, 1)]));
  assert.deepEqual(await outcomeOf(TX_HASH), { ok: false, reason: 'DailyCap', block: 3 });
});

test('outcomeOf reads a refused create as a refusal with no block', async () => {
  useSummary(updateSummary(TX_HASH, CONTRACT, [deniedBytes(null, 2)]));
  assert.deepEqual(await outcomeOf(TX_HASH), { ok: false, reason: 'Paused', block: null });
});

test('outcomeOf returns the contract events of a call that was not refused', async () => {
  useSummary(updateSummary(TX_HASH, CONTRACT, [acceptedBytes(0n), depositedBytes(5n)]));
  assert.deepEqual(await outcomeOf(TX_HASH), {
    ok: true,
    events: [
      { name: 'BlockAccepted', id: 0 },
      { name: 'Deposited', amountMicroCcd: 5n },
    ],
  });
});

test('outcomeOf ignores events that another contract logged', async () => {
  useSummary(updateSummary(TX_HASH, OTHER_CONTRACT, [deniedBytes(3n, 1)]));
  assert.deepEqual(await outcomeOf(TX_HASH), { ok: true, events: [] });
});

test('outcomeOf throws ChainRejected for a transaction the node refused', async () => {
  useSummary({
    type: 'accountTransaction',
    transactionType: 'failed',
    rejectReason: {
      tag: 'RejectedReceive',
      contractAddress: { index: 13109n, subindex: 0n },
      receiveName: 'payout_blocks.release',
      rejectReason: -7,
      parameter: '',
    },
  });
  await assert.rejects(
    () => outcomeOf(TX_HASH),
    (error: unknown) => error instanceof ChainRejected && /WrongStatus/.test(error.message),
  );
});

test('a process without a judge key cannot submit a decision', async () => {
  const account = (address: string) => ({ address, signer: sdk.buildBasicAccountSigner(TEST_KEY) });
  // The server's keys: owner, payee and release. No judge key is loaded in this process.
  useChainDeps({
    client: {} as never,
    contract: CONTRACT,
    initTx: sdk.TransactionHash.fromHexString(INIT_TX),
    accounts: { owner: account(ADMIN), payee: account(PAYEE), release: account(RELEASE) },
  });
  await assert.rejects(
    submitDecision(
      {
        block: 1,
        decisionId: '03'.repeat(32),
        deliveryHash: '22'.repeat(32),
        briefHash: '11'.repeat(32),
        policyVersion: 3,
        satisfied: true,
        verdict: 'Delivered',
        confidence: 'High',
        evidenceHash: '77'.repeat(32),
        expiry: new Date(1_800_001_800_000),
      },
      'judgeA',
    ),
    /this process has no judgeA key/,
  );
});
