import { T } from 'gt-react';
import Dither from '../components/dither/dither';
import Header from '../components/header/header';
import Logo from '../components/logo/logo';
import CopyableField from '../components/copyable-field/copyable-field';
import { theme } from '../styles/theme.css';
import * as styles from './home.css';

export default function Home() {
  return (
    <div className={styles.page}>
      <Header />
      <main className={styles.main}>
        <div className={styles.backdrop}>
          <Dither
            speed={1.5}
            intensity={0.4}
            colors={[
              theme.brand.primary,
              theme.brand.secondary,
              theme.brand.tertiary
            ]}
          />
        </div>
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
          <a
            className={styles.link}
            href="/docs/"
            onClick={event => event.stopPropagation()}
          >
            <T>Documentation</T>
          </a>
          <a
            className={styles.link}
            href="/playground/"
            onClick={event => event.stopPropagation()}
          >
            <T>Playground</T>
          </a>
        </div>
        <CopyableField text='npm install @lordcat/claw -g' />
      </main>
    </div>
  );
}
