import { Button } from '@base-ui/react/button';
import { useQuery } from '@tanstack/react-query';
import { T, useGT } from 'gt-react';
import { ArrowLeft, ChevronRight, FileCode, Folder } from 'lucide-preact';
import { useMemo, useState } from 'preact/hooks';
import { env } from '../../config';
import type { PackageFilesResponse } from '../../types';
import * as packageStyles from '../../pages/package.css';
import HighlightedCode from '../highlighted-code/highlighted-code';
import * as styles from './package-code.css';

interface PackageCodeProps {
  name: string;
  version: string;
}

export default function PackageCode(props: PackageCodeProps) {
  const gt = useGT();
  const [path, setPath] = useState('');
  const {
    data,
    isPending,
    isError,
    refetch
  } = useQuery({
    queryKey: ['package-files', props.name, props.version],
    queryFn: async ({ signal }): Promise<PackageFilesResponse> => {
      const response = await fetch(
        `${env.apiUrl}/packages/${encodeURIComponent(props.name)}`
          + `/${encodeURIComponent(props.version)}/files`,
        { signal }
      );

      if (!response.ok) {
        throw new Error(`GET ${response.url} failed (${response.status})`);
      }

      return response.json();
    }
  });
  const isFile = data?.files.includes(path) || false;
  const {
    data: source,
    isPending: isFilePending,
    isError: isFileError,
    refetch: refetchFile
  } = useQuery({
    queryKey: ['package-file', props.name, props.version, path],
    queryFn: async ({ signal }): Promise<string> => {
      const query = new URLSearchParams({ path });
      const response = await fetch(
        `${env.apiUrl}/packages/${encodeURIComponent(props.name)}`
          + `/${encodeURIComponent(props.version)}/file?${query}`,
        { signal }
      );

      if (!response.ok) {
        throw new Error(`GET ${response.url} failed (${response.status})`);
      }

      return response.text();
    },
    enabled: isFile
  });
  const entries = useMemo(() => {
    const children: {
      name: string;
      path: string;
      isFolder: boolean;
    }[] = [];
    const prefix = path ? `${path}/` : '';

    for (const file of data?.files || []) {
      if (!file.startsWith(prefix)) {
        continue;
      }

      const parts = file.slice(prefix.length).split('/');
      const name = parts[0];

      if (children.some(child => child.name === name)) {
        continue;
      }

      children.push({
        name,
        path: `${prefix}${name}`,
        isFolder: parts.length > 1
      });
    }

    return children.sort((left, right) =>
      Number(right.isFolder) - Number(left.isFolder) || left.name.localeCompare(right.name)
    );
  }, [data, path]);
  const lines = useMemo(() => source?.split(/\r\n|\r|\n/) || [], [source]);

  return (
    <section aria-label={gt('Package code')}>
      {isPending && (
        <p className={packageStyles.message} role="status"><T>Loading files…</T></p>
      )}
      {isError && (
        <div className={packageStyles.message} role="alert">
          <p><T>Could not load package files.</T></p>
          <Button className={packageStyles.button} onClick={() => refetch()}>
            <T>Try again</T>
          </Button>
        </div>
      )}
      {data && (
        <div className={styles.browser}>
          <header className={styles.toolbar}>
            <Button
              className={styles.back}
              disabled={!path}
              onClick={() => setPath(path.split('/').slice(0, -1).join('/'))}
              aria-label={gt('Back to parent folder')}
            >
              <ArrowLeft size={16} aria-hidden="true" />
              <T>Back</T>
            </Button>
            <h2 className={styles.path} aria-live="polite">
              /{props.name}/{path}{path && !isFile && '/'}
            </h2>
          </header>
          {!isFile && (
            <ul className={styles.list} aria-label={gt('Files and folders')}>
              {entries.map(entry => (
                <li key={entry.path}>
                  <Button className={styles.entry} onClick={() => setPath(entry.path)}>
                    {entry.isFolder && (
                      <Folder size={18} className={styles.folder} aria-hidden="true" />
                    )}
                    {!entry.isFolder && <FileCode size={18} aria-hidden="true" />}
                    <span className={styles.name}>
                      {entry.name}{entry.isFolder && '/'}
                    </span>
                    <ChevronRight size={15} aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {isFile && isFilePending && (
            <p className={packageStyles.message} role="status"><T>Loading file…</T></p>
          )}
          {isFile && isFileError && (
            <div className={packageStyles.message} role="alert">
              <p><T>Could not load this file.</T></p>
              <Button className={packageStyles.button} onClick={() => refetchFile()}>
                <T>Try again</T>
              </Button>
            </div>
          )}
          {isFile && source === '' && (
            <p className={styles.empty}><T>This file is empty.</T></p>
          )}
          {isFile && source && (
            <div className={styles.source} tabIndex={0} aria-label={gt('{path} contents', { path })}>
              <pre className={styles.lineNumbers} aria-hidden="true">
                {lines.map((_, index) => index + 1).join('\n')}
              </pre>
              <pre className={styles.code}>
                <HighlightedCode 
                  source={source}
                  language={path.match(/\.([^./]+)$/)?.[1]}
                />
              </pre>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
