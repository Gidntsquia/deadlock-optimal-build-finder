// Feature switches. Each one hides a feature everywhere the user sees it while its code stays in place.

/**
 * Corrupted items (swap an item for its corrupted copy at the Broker). Off: the game removed corrupting
 * items, so no build screen mark, item sheet section, Details line, share image frame, tier list tab or
 * exported in-game text mentions it. The generator, fetch and data code still compute it; set this to
 * true to bring every one of those back if the feature returns.
 */
export const SHOW_CORRUPTION = false;
