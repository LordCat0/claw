import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type {
  Bindings,
  BlockOptions,
  FunctionArgument,
  FunctionBinding
} from '../types.ts';

interface ExtensionBlock {
  opcode?: string;
  blockType?: string;
  text?: ExtensionLabel | ExtensionLabel[];
  arguments?: Record<string, { type?: string; menu?: string }>;
  branchCount?: number;
}

type ExtensionLabel = string | { default?: string };

interface ExtensionInfo {
  id: string;
  blocks: (ExtensionBlock | string)[];
  menus?: Record<string, unknown>;
}

export interface LoadedExtension {
  bindings: Bindings;
  ids: string[];
  url: string;
}

/**
 * reads extension metadata in an isolated worker with size and time limits.
 * @param source - extension javascript source.
 * @returns a promise for the validated extension metadata.
 * @throws {Error} when the source, worker run, or returned metadata is invalid.
 */
export async function readExtensionMetadata (source: string): Promise<ExtensionInfo[]> {
  if (source.length > 16 * 1024 * 1024) {
    throw new Error('Extension source is too large.');
  }
  const timeout = 5000;
  const workerFile = import.meta.url.endsWith('.ts')
    ? './extension-metadata-worker.ts'
    : './extension-metadata-worker.js';
  const worker = new Worker(new URL(workerFile, import.meta.url), {
    execArgv: [],
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: 64 },
    workerData: {
      source,
      deadline: Date.now() + timeout
    }
  });
  try {
    const [{ info, error }] = await once(worker, 'message', {
      signal: AbortSignal.timeout(timeout)
    });
    if (error !== undefined) {
      throw new Error(error);
    }
    const metadata: unknown = JSON.parse(info);
    if (!Array.isArray(metadata) || !metadata.every(isExtensionInfo)) {
      throw new Error('Invalid extension metadata.');
    }
    return metadata;
  } finally {
    await worker.terminate();
  }
}

function isRecord (value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const displayBlocks = ['button', 'label', 'xml'];

function isMetadataName (value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

function isOptionalString (value: unknown): value is string | null | undefined {
  return value == null || typeof value === 'string';
}

function isBlockLabel (value: unknown) {
  return isOptionalString(value) || (isRecord(value) && isOptionalString(value.default));
}

function isBlockArgument (value: unknown) {
  return value == null || (
    isRecord(value) && isOptionalString(value.type) && isOptionalString(value.menu)
  );
}

/**
 * checks an extension's id, menus, and block metadata.
 * @param value - untrusted extension metadata.
 * @returns whether the value has supported extension metadata.
 */
function isExtensionInfo (value: unknown): value is ExtensionInfo {
  if (!isRecord(value) || !isMetadataName(value.id)) {
    return false;
  }
  const { blocks, menus } = value;
  if (menus != null && !isRecord(menus)) {
    return false;
  }
  return Array.isArray(blocks) && blocks.every(isExtensionBlock);
}

/**
 * checks block metadata before turning it into a compiler binding.
 * @param value - untrusted block metadata or display text.
 * @returns whether the value can be safely read as block metadata.
 */
function isExtensionBlock (value: unknown): value is ExtensionBlock | string {
  if (typeof value === 'string') {
    return true;
  }
  if (!isRecord(value)) {
    return false;
  }
  const { blockType, opcode, text, arguments: args, branchCount } = value;
  if (!isOptionalString(blockType)) {
    return false;
  }
  const type = blockType?.toLowerCase();
  if (type && displayBlocks.includes(type)) {
    return true;
  }
  if (!isMetadataName(opcode)) {
    return false;
  }
  const usesBranches = type === 'conditional' || type === 'loop';
  const validBranchCount = branchCount == null || (
    typeof branchCount === 'number' && Number.isInteger(branchCount)
    && branchCount >= 0 && branchCount <= 32
  );
  if (usesBranches && !validBranchCount) {
    return false;
  }
  const labels = Array.isArray(text) ? text : [text];
  if (!labels.every(isBlockLabel)) {
    return false;
  }
  return args == null || (isRecord(args) && Object.values(args).every(isBlockArgument));
}

const primitives: Record<string, number> = {
  number: 4,
  angle: 8,
  color: 9
};
const shadows: Record<string, [string, string]> = {
  matrix: ['matrix', 'MATRIX'],
  note: ['note', 'NOTE'],
  costume: ['looks_costume', 'COSTUME'],
  sound: ['sound_sounds_menu', 'SOUND_MENU']
};

/**
 * turns extension block metadata into argument rules and a block builder.
 * @param id - extension id used in block opcodes.
 * @param block - validated block metadata.
 * @param menus - extension menu definitions.
 * @returns the function binding for the extension block.
 */
function bindBlock(
  id: string, 
  block: ExtensionBlock,
  menus: ExtensionInfo['menus']
): FunctionBinding {
  const type = block.blockType?.toLowerCase();
  const hat = type === 'hat' || type === 'event';
  let blockType: FunctionBinding['blockType'] = 'command';
  if (hat) {
    blockType = 'hat';
  } else if (type === 'reporter' || type === 'boolean') {
    blockType = 'reporter';
  }

  const argumentsInfo = block.arguments || {};
  const names = [block.text].flat().flatMap(label => {
    const text = typeof label === 'string' ? label : label?.default || '';
    return Array.from(text.matchAll(/\[([^\[\]\r\n\u2028\u2029]+)\]/g), match => match[1]);
  }).concat(Object.keys(argumentsInfo));

  const seen: Record<string, boolean> = Object.create(null);
  const parameters = names.flatMap(name => {
    if (seen[name]) {
      return [];
    }
    seen[name] = true;
    const info = Object.hasOwn(argumentsInfo, name) ? argumentsInfo[name] : undefined;
    const type = info?.type?.toLowerCase();
    if (type === 'image') {
      return [];
    }

    const menu = info?.menu;
    let argument: FunctionArgument = Object.hasOwn(primitives, type) ? primitives[type] : 10;
    let shadow = Object.hasOwn(shadows, type) ? shadows[type] : undefined;
    if (menu) {
      const definition = menus?.[menu];
      if (isRecord(definition) && definition.acceptReporters === true) {
        shadow = [`${id}_menu_${menu}`, menu];
      } else {
        argument = 'field';
      }
    }
    return [{
      name,
      type,
      argument,
      shadow
    }];
  });
  const branches = type === 'conditional' || type === 'loop' ? block.branchCount || 1 : 0;

  return {
    kind: 'function',
    blockType,
    ...(type === 'boolean' && {
      resultType: 'boolean'
    }),
    args: [
      ...parameters.map(({ argument }) => argument),
      ...Array<FunctionArgument>(branches + Number(hat)).fill('body')
    ],
    create: ({ inputs, fields, bodies }, compiler) => {
      const blockInputs: BlockOptions['inputs'] = Object.create(null);
      const blockFields: BlockOptions['fields'] = Object.create(null);

      // fill in the block inputs and dropdowns.
      for (const [index, param] of parameters.entries()) {
        if (param.argument === 'field') {
          blockFields[param.name] = [String(fields[index][0]), null];
        } else if (param.shadow) {
          blockInputs[param.name] = compiler.menu(
            param.shadow[0],
            param.shadow[1],
            fields[index],
            inputs[index]
          );
        } else {
          blockInputs[param.name] = param.type === 'boolean'
            ? compiler.boolean(inputs[index])
            : inputs[index];
        }
      }
      for (let index = 0; index < branches; index++) {
        const name = index ? `SUBSTACK${index + 1}` : 'SUBSTACK';
        blockInputs[name] = [2, bodies[parameters.length + index]];
      }
      return {
        opcode: `${id}_${block.opcode}`,
        inputs: blockInputs,
        fields: blockFields,
        ...(hat && {
          topLevel: true,
          next: bodies[parameters.length]
        })
      };
    }
  };
}

export function isExtensionImport (source: string) {
  return source.startsWith('tw:') || source.endsWith('.js');
}

/**
 * resolves a gallery name to a url or a local import to its file path.
 * @param source - gallery specifier or local javascript path.
 * @param importer - path of the importing module.
 * @returns the gallery url or resolved local path.
 * @throws {Error} when a local extension file cannot be resolved.
 */
export function resolveExtensionImport (source: string, importer: string) {
  if (source.startsWith('tw:')) {
    const slug = source.slice(3)
      .split('/')
      .map(encodeURIComponent)
      .join('/');

    return `https://extensions.turbowarp.org/${slug}.js`;
  }
  return fs.realpathSync(path.resolve(path.dirname(importer), source));
}

/**
 * loads an extension and builds bindings from its registered blocks.
 * @param location - extension url or resolved file path.
 * @returns a promise for the bindings, extension ids, and project url.
 * @throws {Error} when loading or reading the extension metadata fails.
 */
export default async function loadExtension (location: string): Promise<LoadedExtension> {
  let url = location;
  let source: string;
  if (location.startsWith('https://')) {
    const response = await fetch(location, {
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    source = await response.text();
  } else {
    source = fs.readFileSync(location, 'utf8');
    url = `data:application/javascript;base64,${Buffer.from(source).toString('base64')}`;
  }

  const info = await readExtensionMetadata(source);
  const bindings: Bindings = Object.create(null);
  for (const { id, blocks, menus } of info) {
    for (const block of blocks) {
      if (typeof block === 'string' || displayBlocks.includes(block.blockType?.toLowerCase())) {
        continue;
      }
      // turn block names into camel case.
      const name = block.opcode.replace(/^_+|_+$/g, '').replace(
        /^[A-Z]+(?=[A-Z][a-z]|_|$)|^[A-Z]|_+([a-zA-Z0-9]+)/g,
        (part, word: string) => {
          if (!word) {
            return part.toLowerCase();
          }
          const segment = /^[A-Z0-9]+$/.test(word) ? word.toLowerCase() : word;
          return segment[0].toUpperCase() + segment.slice(1);
        }
      );
      bindings[name] = bindBlock(id, block, menus);
    }
  }
  return {
    bindings,
    ids: info.map(({ id }) => id),
    url
  };
}
