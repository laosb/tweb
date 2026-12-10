// @vitest-environment node
import {existsSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
// @ts-ignore — a plain node script
import {measure, readBudget} from '../../scripts/import-graph.mjs';

// Blah config/discovery, its schema extension, worker fallback and sandbox stories count towards reloadPage, including dynamic imports.
// Seed custody, its signing, session management, identity succession and the cache reset at load are shared with
// workers and cannot accept page HMR.
// The link hosts (lib/blah/links) are read by wrapUrl, which langPack loads before any boundary. The succession
// hold (lib/blah/successionHold) is read by the worker's succession and by the passcode screen's logout warning.
const BLAH_RELOAD_PAGE_ALLOWANCE = 27;

/**
 * A ratchet over the import graph (scripts/import-graph.mjs): the largest import cycle — what makes an edit reach
 * a hundred test files — the page modules whose edit reloads the page instead of updating hot, those whose hot
 * update makes a second instance of a singleton or a store, and worker modules mentioning import.meta.hot. None may
 * grow past scripts/import-graph.budget.json; lower the budget with `node scripts/import-graph.mjs check --update`
 * when they shrink.
 */
describe('import graph budget', () => {
  it('stays within the budget', async() => {
    const current: Record<string, number> = await measure();
    const budget: Record<string, number> = readBudget();
    if(existsSync(new URL('../config/blah.ts', import.meta.url))) budget.reloadPage += BLAH_RELOAD_PAGE_ALLOWANCE;
    for(const key in budget) {
      expect(current[key], `${key} grew: find what did it with node scripts/import-graph.mjs hmr / why / hazards / cycle`).toBeLessThanOrEqual(budget[key]);
    }
  }, 120_000);
});
