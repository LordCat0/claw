import { Button } from '@base-ui/react/button';
import { Avatar } from '@base-ui/react/avatar';
import { Num, T, useGT, useLocale } from 'gt-react';
import { Download, GitFork, Link, Terminal } from 'lucide-preact';
import { useMemo } from 'preact/hooks';
import { Sparklines, SparklinesLine } from 'react-sparklines';
import type { PackageMetadata } from '../../types';
import { theme } from '../../styles/theme.css';
import CopyableField from '../copyable-field/copyable-field';
import PackageReport from './package-report';
import * as styles from './package-sidebar.css';

interface PackageSidebarProps {
  pkg: PackageMetadata;
}

export default function PackageSidebar(props: PackageSidebarProps) {
  const gt = useGT();
  const locale = useLocale();
  const pkg = props.pkg;
  const command = `claw install ${pkg.name}`;
  const downloads = useMemo(
    () => pkg.downloads.daily.map(day => day.downloads),
    [pkg.downloads.daily]
  );

  const getUserDisplayName = (user: PackageMetadata['collaborators'][0]) =>
    (user.username || user.fullName || gt('Unknown'));

  return (
    <aside className={styles.sidebar} aria-label={gt('Package details')}>
      <section className={styles.install}>
        <h2 className={styles.label}>
          <Terminal size={17} aria-hidden="true" />
          <T>Install</T>
        </h2>
        <CopyableField text={command} />
      </section>

      {pkg.repository && (
        <section className={styles.section}>
          <h2 className={styles.label}><T>Repository</T></h2>
          <a className={styles.externalLink} href={pkg.repository}>
            <GitFork size={17} aria-hidden="true" />
            {pkg.repository.replace(/^https?:\/\//, '')}
          </a>
        </section>
      )}
      {pkg.homepage && (
        <section className={styles.section}>
          <h2 className={styles.label}><T>Homepage</T></h2>
          <a className={styles.externalLink} href={pkg.homepage}>
            <Link size={17} aria-hidden="true" />
            {pkg.homepage.replace(/^https?:\/\//, '')}
          </a>
        </section>
      )}

      <section className={styles.section}>
        <h2 className={styles.label}>
          <Download size={14} aria-hidden="true" />
          <T>Weekly downloads</T>
        </h2>
        <div className={styles.downloads}>
          <strong className={styles.total}><Num>{pkg.downloads.total}</Num></strong>
          <div
            className={styles.chart}
            role="img"
            aria-label={gt('Daily downloads: {days}', {
              days: pkg.downloads.daily.map(
                day => `${day.date}: ${day.downloads.toLocaleString(locale)}`
              ).join(', ')
            })}
          >
            <Sparklines data={downloads} width={180} height={44} min={0}>
              <SparklinesLine color={theme.brand.primary} style={{ strokeWidth: 2 }} />
            </Sparklines>
          </div>
        </div>
        <p className={styles.period}>
          <time dateTime={pkg.downloads.start}>{pkg.downloads.start}</time>
          {' – '}
          <time dateTime={pkg.downloads.end}>{pkg.downloads.end}</time>
        </p>
      </section>

      <dl className={styles.facts}>
        <div>
          <dt className={styles.label}><T>Version</T></dt>
          <dd className={styles.value}>{pkg.version}</dd>
        </div>
        <div>
          <dt className={styles.label}><T>License</T></dt>
          <dd className={styles.value}>{pkg.license || <T>Not specified</T>}</dd>
        </div>
        <div className={styles.lastPublish}>
          <dt className={styles.label}><T>Last publish</T></dt>
          <dd className={styles.value}>
            <time dateTime={pkg.lastPublishedAt}>
              {new Date(pkg.lastPublishedAt).toLocaleDateString(locale)}
            </time>
          </dd>
        </div>
      </dl>

      {pkg.collaborators.length > 0 && (
        <section className={styles.section}>
          <h2 className={styles.label}><T>Collaborators</T></h2>
          <ul className={styles.collaborators}>
            {pkg.collaborators.map(user => (
              <li key={user.id}>
                <a
                  className={styles.collaborator}
                  href={`/profile/${user.id.replace(/^user_/, '')}`}
                >
                  <Avatar.Root className={styles.avatar} aria-hidden="true">
                    <Avatar.Image
                      className={styles.avatarImage}
                      src={user.imageUrl}
                    />
                    <Avatar.Fallback>
                      {getUserDisplayName(user).slice(0, 1).toUpperCase()}
                    </Avatar.Fallback>
                  </Avatar.Root>
                  {getUserDisplayName(user)}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      <PackageReport name={pkg.name} />
    </aside>
  );
}
