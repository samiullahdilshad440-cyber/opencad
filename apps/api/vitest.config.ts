import { defineConfig } from 'vitest/config';
// scrypt sign-ups + embedded Postgres boot are CPU-heavy; leave headroom when turbo runs every package at once.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], hookTimeout: 60_000, testTimeout: 30_000, coverage: { provider: 'v8', include: ['src/**'] } } });
