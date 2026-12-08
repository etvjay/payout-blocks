// The spend guard for the live scripts. A script that sends calls from the owner's account counts the owner's fees and
// stops before a call that would take them over the cap. Testnet only.

/** The owner's balance before the v3 setup, in micro CCD. The owner's fees are counted from it. */
export const V3_SETUP_OWNER_BALANCE_MICRO_CCD = 17_245_413_881n;
/** The owner's deposit into the contract, in micro CCD. It stays in the contract as escrow, so it is not a fee. */
export const DEPOSIT_MICRO_CCD = 50_000_000n;
/** The most the owner may spend on fees for the testnet build, in micro CCD. */
export const OWNER_FEE_CAP_MICRO_CCD = 1_400_000_000n;

/**
 * The most one owner call may cost, in micro CCD. The bounds are estimates: the costs seen on testnet, plus room for the
 * growth as the contract holds more blocks (about 8,333 micro CCD per energy unit). A pause has no cost seen yet, so its
 * bound takes the approval's cost plus that growth. The guard checks the fees actually paid before each call.
 */
export const CALL_BOUNDS_MICRO_CCD = {
  deposit: 10_000_000n,
  approve: 18_000_000n,
  create: 18_000_000n,
  release: 23_000_000n,
  setPaused: 20_000_000n,
  registerJudge: 20_000_000n,
} as const;

/** The owner's fees since the v3 setup, in micro CCD: the balance drop, less the deposit. */
export function ownerFeesSpent(balanceMicro: bigint): bigint {
  return V3_SETUP_OWNER_BALANCE_MICRO_CCD - balanceMicro - DEPOSIT_MICRO_CCD;
}

/**
 * Throws when the fees so far plus `reserveMicro` would go over the cap, so the script stops before the call. The reserve
 * is the most this call and any call that must follow it can cost. `before` names the call in the error.
 */
export function assertWithinCap(feesMicro: bigint, reserveMicro: bigint, before: string): void {
  if (feesMicro + reserveMicro > OWNER_FEE_CAP_MICRO_CCD) {
    throw new Error(
      `fees are ${feesMicro} micro CCD and the call may cost ${reserveMicro} more, over the ${OWNER_FEE_CAP_MICRO_CCD} micro CCD cap; stopped before ${before}`,
    );
  }
}
