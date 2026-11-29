import type { KnipConfig } from 'knip';

export default {
  entry: [
    'src/{index,cron,import}.ts!',
    'scripts/{init-db,verify-db,gallery-schema}.ts!',
    'scripts/verify-legacy-fixture.ts',
    // Bun runs these directly, rather than through static imports.
    'tests/offline.ts',
    'tests/fixtures/{block-network,cli-offline,quiet-cron}.ts',
    'tests/fixtures/legacy-prisma-roundtrip.cjs',
  ],
  project: ['**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}!', '!tests/**!'],
  includeEntryExports: true,
} satisfies KnipConfig;
