import * as styles from './logo.css';

interface LogoProps {
  showWordmark?: boolean;
  width?: number | string;
  height?: number | string;
}

export default function Logo(props: LogoProps) {
  const defaultHeight = typeof props.width === 'undefined'
    ? 54 : undefined;

  return (
    <img
      className={styles.logo}
      src={props.showWordmark ? '/images/wordmark.png' : '/images/claw.svg'}
      alt="Claw"
      width={props.width}
      height={props.height ?? defaultHeight}
    />
  );
}
