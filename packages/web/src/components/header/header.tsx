import { Show, SignInButton, SignUpButton } from '@clerk/react';
import { Button } from '@base-ui/react/button';
import { Input } from '@base-ui/react/input';
import { T, useGT } from 'gt-react';
import { Search } from 'lucide-preact';
import { route } from 'preact-router';
import Logo from '../logo/logo';
import ProfileMenu from '../profile-menu/profile-menu';
import * as styles from './header.css';

interface HeaderProps {
  query?: string;
}

export default function Header(props: HeaderProps) {
  const gt = useGT();

  return (
    <header className={styles.header}>
      <a href="/" className={styles.homeLink} aria-label={gt('Claw home')}>
        <Logo width={44} />
      </a>
      <form
        role="search"
        action="/search"
        className={styles.search}
        onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const params = new URLSearchParams({ q: String(data.get('q')).trim() });
          route(`/search?${params}`);
        }}
      >
        <Button type="submit" className={styles.searchButton} aria-label={gt('Search')}>
          <Search size={20} strokeWidth={1.8} aria-hidden="true" />
        </Button>
        <Input
          type="search"
          name="q"
          defaultValue={props.query || ''}
          maxLength={64}
          aria-label={gt('Search packages')}
          placeholder={gt('Search packages')}
          className={styles.searchInput}
        />
      </form>
      <nav aria-label={gt('Account')} className={styles.account}>
        <Show when="signed-out">
          <SignInButton mode="modal">
            <Button className={styles.signIn}><T>Sign in</T></Button>
          </SignInButton>
          <SignUpButton mode="modal">
            <Button className={styles.signUp}><T>Sign up</T></Button>
          </SignUpButton>
        </Show>
        <Show when="signed-in">
          <ProfileMenu />
        </Show>
      </nav>
    </header>
  );
}
