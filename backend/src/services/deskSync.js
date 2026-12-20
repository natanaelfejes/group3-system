// ===== Desk sync: simulator -> desks table =====
// The admin pages only show desks that have a row in the desks table, but nothing else adds one for a new
// simulator desk. This adds a free row (no user) for every MAC the simulator lists and the table doesn't have yet.
// It only ever adds: a desk that is briefly offline, or gone from the simulator, keeps its row and its user.
// deps: listMacs() -> ['cd:fb:...'], knownMacs() -> ['cd:fb:...'], getConfig(mac) -> { manufacturer },
// addDesk(mac, manufacturer) -> true if a row was added. Returns the MACs that were added. Never throws.
const MAC = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/; // the format the desks table accepts

export async function syncDesks({ listMacs, knownMacs, getConfig, addDesk }) {
  const added = [];
  try {
    const known = new Set((await knownMacs()).map((mac) => mac.toLowerCase()));
    for (const mac of (await listMacs()).map((id) => String(id).toLowerCase())) {
      if (known.has(mac) || !MAC.test(mac)) continue;
      try {
        const { manufacturer } = await getConfig(mac);
        if (await addDesk(mac, manufacturer || 'unknown')) added.push(mac);
      } catch (err) {
        // desk off or unreachable right now: the next run tries again
        console.warn(`Desk sync: skipped ${mac}: ${err.message || err.code}`);
      }
    }
  } catch (err) {
    // simulator or database down: nothing to do until the next run
    console.error(`Desk sync: ${err.message || err.code}`);
  }
  if (added.length) console.log(`Desk sync: added ${added.join(', ')}`);
  return added;
}
