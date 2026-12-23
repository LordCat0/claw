import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { projectSchema, packageSchema } from '../schemas.ts';

export function getClawFile() {
  if (!existsSync('claw.json')) {
    throw new Error('claw.json not found.');
  }

  let clawFile: unknown;
  try {
    clawFile = JSON.parse(readFileSync('claw.json', 'utf-8'));
  } catch {
    throw new Error('Invalid claw.json file.');
  }

  const isProject = typeof clawFile === 'object' && clawFile
    && 'type' in clawFile && clawFile.type === 'project';
  const schema = isProject ? projectSchema : packageSchema;

  const result = schema.safeParse(clawFile);
  if (!result.success) {
    throw new Error('Invalid claw.json file.');
  }

  return result.data;
}

// Edits the file itself, as getClawFile leaves out fields it does not know
export async function writeDependencies(dependencies: Record<string, string>) {
  const source = await readFile('claw.json', 'utf-8');
  const clawFile = JSON.parse(source);
  if (JSON.stringify(clawFile.dependencies || {})
    === JSON.stringify(dependencies)) {
    return;
  }

  clawFile.dependencies = dependencies;
  const indent = source.match(/^\s*\{\s*?\n([ \t]+)/)?.[1] || 2;
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const ending = source.match(/\s*$/)?.[0] || '';
  await writeFile(
    'claw.json',
    JSON.stringify(clawFile, null, indent).replaceAll('\n', newline) + ending
  );
}
