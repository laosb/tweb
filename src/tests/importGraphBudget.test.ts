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
// The connection addresses (lib/blah/mediaEndpoint) are chosen in dcConfigurator.
const BLAH_RELOAD_PAGE_ALLOWANCE = 29;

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
