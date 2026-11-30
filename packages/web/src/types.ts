export interface PackageDownloads {
  start: string;
  end: string;
  total: number;
  daily: {
    date: string;
    downloads: number;
  }[];
}

export interface PackageMetadata {
  name: string;
  version: string;
  latest: string;
  description: string;
  license: string;
  repository: string;
  homepage: string;
  keywords: string[];
  dependencies: Record<string, string>;
  dependencyCount: number;
  dependentCount: number;
  versionCount: number;
  visibility: string;
  publishedAt: string;
  publisherId: string;
  lastPublishedAt: string;
  releases: {
    version: string;
    publishedAt: string;
    publisherId: string;
  }[];
  collaborators: {
    id: string;
    username: string | null;
    fullName: string | null;
    imageUrl: string;
  }[];
  downloads: PackageDownloads;
}

export interface PackageFilesResponse {
  name: string;
  version: string;
  files: string[];
}

export interface PackageDependentsResponse {
  total: number;
  packages: {
    name: string;
    version: string;
    description: string;
    publishedAt: string;
    publisherId: string;
  }[];
}

export interface SearchPackage {
  name: string;
  description: string;
  version: string;
  publishedAt: string;
  publisherId: string;
  versions: number;
}

export interface SearchResponse {
  packages: SearchPackage[];
  total: number;
}

export interface UserProfile {
  id: string;
  username: string | null;
  fullName: string | null;
  imageUrl: string;
  createdAt: string;
  packages: SearchPackage[];
  total: number;
}
