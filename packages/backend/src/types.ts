export interface PackageDistribution {
  tarball: string;
  integrity: string;
  size: number;
}

export interface PackageVersion {
  name: string;
  version: string;
  description: string;
  main: string;
  license: string;
  repository: string;
  homepage: string;
  keywords: string[];
  dependencies: Record<string, string>;
  publisherId: string;
  dist: PackageDistribution;
  publishedAt: Date;
}

export interface PackageDownloads {
  start: string;
  end: string;
  total: number;
  daily: {
    date: string;
    downloads: number;
  }[];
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

interface SearchPackage {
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
