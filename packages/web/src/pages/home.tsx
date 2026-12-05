import { T } from 'gt-react';
import { Terminal } from 'lucide-preact';
import Header from '../components/header/header';
import Logo from '../components/logo/logo';
import CopyableField from '../components/copyable-field/copyable-field';
import * as styles from './home.css';

export default function Home() {
  return (
    <div className={styles.page}>
      <Header />
      <main className={styles.main}>
        <Logo
          height={100}
          showWordmark
        />
        <p className={styles.description}>
          <T>
            A programming language and package manager that compiles to Scratch projects.
          </T>
        </p>
        <div className={styles.links}>
          <a className={styles.browse} href="/search">
            <T>Browse packages</T>
          </a>
          <a className={styles.link} href="/docs/">
            <T>Documentation</T>
          </a>
        </div>
        <span className={styles.installation}>
          <Terminal size={20} aria-disabled={true} />
          <T>Installation (Requires Node.js 24 or newer)</T>
        </span>
        <CopyableField text='curl -fsSL https://claw.lordcat.dev/install.cjs | node' />
      </main>
    </div>
  );
}
