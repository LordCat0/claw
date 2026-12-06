import { T } from 'gt-react';
import Header from '../components/header/header';
import * as styles from './home.css';

export default function NotFound() {
  return (
    <div className={styles.page}>
      <Header />
      <main className={styles.main}>
        <h1 className={styles.heading}>
          <T>404 Not found</T>
        </h1>
        <p>
          <T>Whatever you were looking for is not here.</T>
        </p>
        <a className={styles.browse} href="/">
          <T>Go home</T>
        </a>
      </main>
    </div>
  );
}
