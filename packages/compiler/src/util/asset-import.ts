import path from 'node:path';

export const AssetType = {
  Costume: 'costume',
  Sound: 'sound'
} as const;
export type AssetType = (typeof AssetType)[keyof typeof AssetType];

const formats: Record<string, AssetType> = {
  svg: AssetType.Costume,
  png: AssetType.Costume,
  jpg: AssetType.Costume,
  jpeg: AssetType.Costume,
  wav: AssetType.Sound,
  mp3: AssetType.Sound
};

/**
 * recognizes supported costume and sound imports by file extension.
 * @param source - import specifier or asset path.
 * @returns the asset kind and format, or undefined for unsupported imports.
 */
export function assetImport (source: string) {
  const dataFormat = path.extname(source).slice(1).toLowerCase();

  if (!source.startsWith('tw:') && Object.hasOwn(formats, dataFormat)) {
    return {
      type: formats[dataFormat],
      dataFormat
    };
  }
}
