/** Pure HOME schedule to Pi monotonic timestamp conversion. */
export function mapNativeStart({atMs, nowMs, readyHomeNs, readyAgeMs, minLeadMs=1100, maxReadyAgeMs=1000}) {
  for (const [name, value] of Object.entries({atMs,nowMs,readyAgeMs,minLeadMs,maxReadyAgeMs}))
    if (!Number.isFinite(value)) throw Error(`Invalid ${name}`);
  if (readyAgeMs < 0 || readyAgeMs > maxReadyAgeMs) throw Error('Stale HOME mapping');
  const leadMs = atMs - nowMs;
  if (leadMs < minLeadMs) throw Error('Insufficient HOME lead time');
  if (leadMs > 60000) throw Error('Unreasonable HOME lead time');
  if (typeof readyHomeNs !== 'bigint' || readyHomeNs <= 0n) throw Error('Invalid HOME nanoseconds');
  return Object.freeze({homeNs:(readyHomeNs + BigInt(Math.round((leadMs+readyAgeMs)*1e6))).toString(),leadMs});
}
