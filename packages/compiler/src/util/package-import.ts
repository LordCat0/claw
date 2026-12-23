import { extensions } from '../blocks/index.ts';
import { assetImport } from './asset-import.ts';
import { isExtensionImport } from './load-extension.ts';

/**
 * recognizes bare names, which use an installed package before a local file.
 * @param source - import specifier.
 * @returns whether an installed package comes first for this import.
 */
export function isPackageImport (source: string) {
  return /^[^./\\][^/\\]*$/.test(source) &&
    !source.endsWith('.claw') &&
    !Object.hasOwn(extensions, source) &&
    !assetImport(source) &&
    !isExtensionImport(source);
}
