import { useQuery } from '@tanstack/react-query';
import { T, useGT } from 'gt-react';
import Markdown, { ReactRenderer } from 'marked-react';
import type { ReactNode } from 'preact/compat';
import Prism from 'prismjs';
import prismIncludeLanguages from '../../../../docs/src/theme/prism-include-languages';
import { env } from '../../config';
import * as styles from './package-readme.css';

interface PackageReadmeProps {
  name: string;
  version: string;
}

Prism.manual = true;
prismIncludeLanguages(Prism);

function renderToken(token: Prism.TokenStream, index = 0): ReactNode {
  if (typeof token === 'string') {
    return token;
  }

  if (Array.isArray(token)) {
    return token.map(renderToken);
  }

  return (
    <span key={index} className={token.type}>
      {renderToken(token.content)}
    </span>
  );
}

function markdownUrl(value: string) {
  try {
    const url = new URL(value, window.location.href);

    if (['http:', 'https:', 'mailto:'].includes(url.protocol)) {
      return value;
    }
  } catch {
    return undefined;
  }
}

const renderer = {
  code: function (this: ReactRenderer, snippet: string, lang?: string) {
    if (!/^claw(?:\s|$)/i.test(lang || '')) {
      return ReactRenderer.prototype.code.call(this, snippet, lang);
    }

    return (
      <pre key={this.elementId}>
        <code className="language-claw">
          {renderToken(Prism.tokenize(snippet, Prism.languages.claw))}
        </code>
      </pre>
    );
  },
  link: function (this: ReactRenderer, href: string, text: ReactNode) {
    return (
      <a
        key={this.elementId}
        href={markdownUrl(href)}
        >
          {text}
      </a>
    );
  },
  image: function (this: ReactRenderer, src: string, alt: string, title?: string | null) {
    return (
      <img
        key={this.elementId}
        src={markdownUrl(src)}
        alt={alt}
        title={title || undefined}
        loading="lazy"
      />
    );
  }
};

export default function PackageReadme(props: PackageReadmeProps) {
  const gt = useGT();
  const { data: readme, isPending, isError } = useQuery({
    queryKey: ['package-file', props.name, props.version, 'README.md'],
    queryFn: async ({ signal }): Promise<string> => {
      const response = await fetch(
        `${env.apiUrl}/packages/${encodeURIComponent(props.name)}`
          + `/${encodeURIComponent(props.version)}/file?path=README.md`,
        { signal }
      );

      if (response.status === 404) {
        return '';
      }

      if (!response.ok) {
        throw new Error(`GET ${response.url} failed (${response.status})`);
      }

      return response.text();
    }
  });

  return (
    <article className={styles.readme} aria-label={gt('Readme')}>
      {isPending && <p role="status"><T>Loading readme…</T></p>}
      {isError && <p role="alert"><T>Could not load this readme.</T></p>}
      {readme?.trim() && (
        <Markdown
          value={readme}
          renderer={renderer}
        />)
      }
      {readme !== undefined && !readme.trim() && (
        <p>
          <T>No readme has been provided for this package.</T>
        </p>
      )}
    </article>
  );
}
