import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ContractSnapshotSchema, type ContractSnapshot } from './schemas.ts';

const docsSiteDir = resolve(import.meta.dirname, '..');
const appRoot = resolve(docsSiteDir, '..');

export function contractPaths(): { source: string; snapshot: string; appRoot: string; packageJson: string } {
  return {
    source: resolve(docsSiteDir, 'contracts', 'contracts.source.json'),
    snapshot: resolve(docsSiteDir, 'contracts', 'snapshots', 'contracts.json'),
    appRoot,
    packageJson: resolve(appRoot, 'package.json'),
  };
}

function sourceRevision(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: appRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'uncommitted';
  }
}

export function digestContracts(contracts: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(contracts)).digest('hex')}`;
}

export function generateSnapshot(): ContractSnapshot {
  const paths = contractPaths();
  const source = JSON.parse(readFileSync(paths.source, 'utf8')) as { contracts: unknown };
  const appPackage = JSON.parse(readFileSync(paths.packageJson, 'utf8')) as { version?: string };
  const contracts = source.contracts;
  const snapshot: ContractSnapshot = {
    schemaVersion: 1,
    productVersion: appPackage.version ?? '0.0.0',
    sourceRevision: sourceRevision(),
    generatedAt: new Date().toISOString(),
    contracts: contracts as ContractSnapshot['contracts'],
    digest: digestContracts(contracts),
  };
  mkdirSync(dirname(paths.snapshot), { recursive: true });
  writeFileSync(paths.snapshot, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  return snapshot;
}

export function readSnapshot(): ContractSnapshot {
  const parsed = ContractSnapshotSchema.safeParse(JSON.parse(readFileSync(contractPaths().snapshot, 'utf8')));
  if (!parsed.success) throw new Error(`Invalid contract snapshot: ${parsed.error.message}`);
  return parsed.data;
}
