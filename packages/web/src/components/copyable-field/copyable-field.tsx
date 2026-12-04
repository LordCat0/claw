import { useState } from 'preact/hooks';
import { Copy, Check } from 'lucide-preact';
import * as styles from './copyable-field.css';

interface CopyableFieldProps {
  text: string
}

export default function CopyableField(props: CopyableFieldProps) {
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(props.text);
      setCopied(true);
    } catch (e) {
      alert('Unable to copy to clipboard: ' + e);
    }
  };

  return (
    <code className={styles.field}>
      <span>
        {props.text}
      </span>
      {copied ? (
        <Check
          className={styles.icon}
          width={16}
          height={16}
        />
        ) : (
        <Copy
          className={styles.icon}
          width={16}
          height={16}
          onClick={onCopy}
        />
      )}
    </code>
  );
}