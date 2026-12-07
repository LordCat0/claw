import { Fragment } from 'preact';
import { Highlight, Prism } from 'prism-react-renderer';
import prismIncludeLanguages from '../../../../docs/src/theme/prism-include-languages';
import * as styles from './highlighted-code.css';

interface HighlightedCodeProps {
  source: string;
  language?: string;
}

prismIncludeLanguages(Prism);

const theme = {
  plain: {},
  styles: []
};

export default function HighlightedCode(props: HighlightedCodeProps) {
  const language = props.language?.toLowerCase() || '';
  const grammar = Prism.languages[language];
  if (typeof grammar !== 'object' || !Object.hasOwn(Prism.languages, language)) {
    return <code>{props.source}</code>;
  }

  const lineBreaks = props.source.match(/\r\n|\r|\n/g);
  return (
    <Highlight code={props.source} language={language} theme={theme}>
      {result => (
        <code className={styles.highlightedCode}>
          {result.tokens.map((line, index) => (
            <Fragment key={index}>
              {lineBreaks?.[index - 1]}
              {line.filter(token => !token.empty).map((token, index) => (
                <span key={index} {...result.getTokenProps({ token })} />
              ))}
            </Fragment>
          ))}
        </code>
      )}
    </Highlight>
  );
}
